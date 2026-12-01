/**
 * Browser half of dsh-session-delete-lead.
 *
 * Adds a red "删除对话" entry to every session row's context menu (right click or the
 * ellipsis button), asks for confirmation, then calls the host's `leadSessionDelete`
 * remote service. This file ships pre-built as a UMD-style module and is mounted
 * as-is by @deepseek-ai/dsh-client-modules — there is no build step.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-delete-lead',
  factory: (require) => {
    const React = require('react')
    const exports = {}

    const SESSION_ID = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    const parseSessionId = (value) => {
      if (typeof value !== 'string' || !SESSION_ID.test(value))
        throw new Error('会话 id 不合法，本次未发送删除请求。')
      return value
    }
    const codec = (typeName, parse) => ({
      mode: 'strict',
      typeSymbol: 'dsh-session-delete-lead#' + typeName,
      create: () => ({ parse }),
    })
    const DESCRIPTORS = [{
      id: 'dsh-session-delete-lead#leadSessionDelete/deleteSession',
      service: 'leadSessionDelete',
      namespace: 'leadSessionDelete',
      method: 'deleteSession',
      invocation: { kind: 'direct' },
      result: codec('DeleteResult', (value) => value),
      parameters: [
        { name: 'sessionId', wire: 'sessionId', source: 'json', codec: codec('SessionId', parseSessionId) },
      ],
    }]

    // Pending confirmation, shared between the menu contribution and the overlay.
    let pending = null
    const listeners = new Set()
    const subscribe = (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
    const read = () => pending
    const write = (next) => {
      pending = next
      for (const listener of [...listeners]) listener()
    }

    let deleteSession = async () => {
      throw new Error('dsh-session-delete-lead: 宿主服务不可达（插件未挂载成功），请重启 DSH 后再试。')
    }

    const styles = {
      overlay: {
        position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(8, 10, 14, 0.5)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px',
      },
      card: {
        width: '440px', maxWidth: '94vw', borderRadius: '14px', padding: '20px 22px',
        background: 'var(--dsh-surface, #1f2430)', color: 'var(--dsh-text, #e8eaf0)',
        boxShadow: '0 18px 60px rgba(0, 0, 0, 0.45)', fontSize: '14px', lineHeight: 1.65,
        border: '1px solid rgba(255, 255, 255, 0.09)',
      },
      title: { margin: '0 0 10px', fontSize: '16px', fontWeight: 600 },
      body: { margin: '0 0 6px', opacity: 0.86 },
      hint: { margin: '0 0 16px', opacity: 0.66, fontSize: '13px' },
      error: { margin: '0 0 12px', color: '#ff8b8b', fontSize: '13px', whiteSpace: 'pre-wrap' },
      actions: { display: 'flex', justifyContent: 'flex-end', gap: '10px' },
      button: {
        padding: '8px 16px', borderRadius: '9px', fontSize: '13px', cursor: 'pointer',
        border: '1px solid rgba(255, 255, 255, 0.16)', background: 'transparent', color: 'inherit',
      },
      danger: { borderColor: 'transparent', background: '#d94b4b', color: '#fff', fontWeight: 600 },
    }

    function ConfirmDeleteDialog() {
      const [request, setRequest] = React.useState(read())
      const [busy, setBusy] = React.useState(false)
      const [failure, setFailure] = React.useState(null)

      React.useEffect(() => subscribe(() => {
        setRequest(read())
        setBusy(false)
        setFailure(null)
      }), [])

      if (request === null) return null

      const confirm = async () => {
        setBusy(true)
        setFailure(null)
        try {
          await deleteSession(request.sessionId)
          setBusy(false)
          write(null)
        } catch (error) {
          setBusy(false)
          setFailure(error && error.message ? error.message : String(error))
        }
      }

      return React.createElement('div', {
        style: styles.overlay,
        role: 'dialog',
        'aria-modal': 'true',
        onMouseDown: (event) => { if (event.target === event.currentTarget && !busy) write(null) },
      }, React.createElement('div', { style: styles.card },
        React.createElement('h2', { style: styles.title }, '永久删除这个对话？'),
        React.createElement(React.Fragment, null,
            React.createElement('p', { style: styles.body }, '「' + (request.displayTitle || request.sessionId) + '」的全部聊天记录会从本机删除：会话日志、侧栏缓存、投影记录，以及它在工作区里的位置。'),
            React.createElement('p', { style: styles.hint }, '该对话在工作区里生成的文件不受影响。此操作不可撤销，没有回收站。'),
            failure === null ? null : React.createElement('p', { style: styles.error }, failure),
            React.createElement('div', { style: styles.actions },
              React.createElement('button', {
                type: 'button', style: styles.button, disabled: busy,
                onClick: () => { if (!busy) write(null) },
              }, '取消'),
              React.createElement('button', {
                type: 'button', style: { ...styles.button, ...styles.danger }, disabled: busy,
                onClick: () => { void confirm() },
              }, busy ? '正在删除…' : '永久删除'),
            ),
          ),
      ))
    }

    exports.name = 'dsh-session-delete-lead'
    exports.inject = ['contextMenus', 'slots', 'remote', 'sessions']
    exports.apply = async function apply(ctx) {
      const remote = ctx.get('remote')
      try {
        await remote.$mount({ package: 'dsh-session-delete-lead', descriptors: DESCRIPTORS })
      } catch (error) {
        console.warn('[dsh-session-delete-lead] remote mount failed:', error && error.message ? error.message : error)
      }
      const lookup = () => {
        try {
          return ctx.get('remote.leadSessionDelete') || ctx.get('remote.dsh-session-delete-lead')
        } catch {
          return undefined
        }
      }
      deleteSession = async (sessionId) => {
        const service = lookup()
        if (service === undefined || service === null)
          throw new Error('无法连接宿主的删除服务：插件没有挂载成功，重启 DSH 后再试。')
        const result = await service.deleteSession(sessionId)
        // The host removes files; nobody broadcasts 'api-session/removed' for this, so the
        // client mirror keeps the row (and would move it to 未分组). Drop it locally.
        try {
          const sessions = ctx.get('sessions')
          if (sessions !== undefined && sessions !== null && typeof sessions.handleSessionRemoved === 'function')
            sessions.handleSessionRemoved(sessionId)
          else
            console.warn('[dsh-session-delete-lead] sessions service cannot drop a row')
        } catch (error) {
          console.warn('[dsh-session-delete-lead] dropping the sidebar row failed:', error && error.message ? error.message : error)
        }
        return result
      }

      // 会话行的 running 状态来自客户端会话镜像；宿主侧另有两道闸门，
      // 这里只是把"不能删"提前到菜单上，免得用户点了才看到红字。
      const sessionsService = ctx.get('sessions')
      const isRunning = (sessionId) => {
        try {
          const row = sessionsService?.list?.getSnapshot?.()?.byId?.[sessionId]
          return row?.running === true
        } catch {
          return false
        }
      }

      const register = () => ctx.contextMenus.register({
        id: 'session.delete',
        target: 'session',
        order: 400,
        observe: () => sessionsService === undefined || sessionsService === null ? [] : [sessionsService.list],
        resolve: (target) => {
          const running = isRunning(target.sessionId)
          return [{
            id: 'delete',
            label: running ? '删除对话（运行中，先停止）' : '删除对话',
            disabled: running,
            danger: true,
            separatorBefore: true,
            run: () => write({
              sessionId: target.sessionId,
              displayTitle: target.displayTitle,
              running,
            }),
          }]
        },
      })

      ctx.effect(register, 'dsh-session-delete-lead: session menu entry')

      // 确认框挂在 shell.overlay 上；同样交给 ctx.effect 管，插件卸载时一起撤掉。
      ctx.effect(
        () => ctx.slots.register({ name: 'shell.overlay', id: 'session-delete-confirm' }, ConfirmDeleteDialog),
        'dsh-session-delete-lead: delete confirmation overlay',
      )
    }

    return exports
  },
})
