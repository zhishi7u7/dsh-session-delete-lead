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
    // 每一个宿主方法都必须在这里声明一次：api-gateway 的 installMethods 只安装
    // descriptors 里列出的方法，没声明的在客户端就是 undefined（不会报错，只是静默缺失）。
    // 0.2.4 曾漏掉 listKnown，导致清扫逻辑永远走 `?.()` 的短路分支、从未执行。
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
    }, {
      id: 'dsh-session-delete-lead#leadSessionDelete/listKnown',
      service: 'leadSessionDelete',
      namespace: 'leadSessionDelete',
      method: 'listKnown',
      invocation: { kind: 'direct' },
      result: codec('KnownList', (value) => value),
      parameters: [],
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
        // The host now broadcasts 'api-session/removed'; this local drop stays as the
        // fallback for a mirror that did not receive it (and makes the drop immediate).
        try {
          const sessions = ctx.get('sessions')
          if (sessions !== undefined && sessions !== null && typeof sessions.handleSessionRemoved === 'function') {
            // Guard: the broadcast may already have dropped the row.
            const row = sessions.list?.getSnapshot?.()?.byId?.[sessionId]
            if (row !== undefined) sessions.handleSessionRemoved(sessionId)
          } else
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

      // 自愈：拿宿主「此刻确实存在」的会话全集，反过来校对客户端镜像。
      // 镜像里有、宿主哪儿都找不到的行，就是删干净后残留的影分身——它没有工作区
      // 可挂，只能显示成「未分组」。按会话移除对待，把行摘掉。
      // 判据是「不存在」而非「未登记」：磁盘还在的会话是真实数据，绝不碰。
      const sweepStaleRows = async () => {
        try {
          const service = lookup()
          if (service === undefined || service === null || typeof service.listKnown !== 'function') {
            console.warn('[dsh-session-delete-lead] listKnown 不可用：宿主与客户端的 DESCRIPTORS 不一致，本次跳过残留行清扫。')
            return
          }
          const result = await service.listKnown()
          const known = Array.isArray(result?.known) ? result.known : null
          if (known === null) return
          const sessions = ctx.get('sessions')
          if (sessions === undefined || sessions === null || typeof sessions.handleSessionRemoved !== 'function') return
          const byId = sessions.list?.getSnapshot?.()?.byId ?? {}
          const alive = new Set(known)
          const dropped = Object.keys(byId).filter((id) => !alive.has(id))
          for (const id of dropped) sessions.handleSessionRemoved(id)
          if (dropped.length > 0)
            console.warn('[dsh-session-delete-lead] 已摘除残留侧栏行：' + dropped.join(', '))
        } catch (error) {
          console.warn('[dsh-session-delete-lead] sweeping stale rows failed:', error && error.message ? error.message : error)
        }
      }
      // 延后一拍：宿主半侧与连接此时可能还没就绪，立刻调用会拿到 undefined。
      ctx.effect(() => {
        const timer = setTimeout(() => { void sweepStaleRows() }, 1500)
        return () => { clearTimeout(timer) }
      }, 'dsh-session-delete-lead: sweep stale sidebar rows')

      // 确认框挂在 shell.overlay 上；同样交给 ctx.effect 管，插件卸载时一起撤掉。
      ctx.effect(
        () => ctx.slots.register({ name: 'shell.overlay', id: 'session-delete-confirm' }, ConfirmDeleteDialog),
        'dsh-session-delete-lead: delete confirmation overlay',
      )
    }

    return exports
  },
})
