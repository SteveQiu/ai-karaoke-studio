import { Check, ChevronRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface AppMenuItem {
  id: string
  label: string
  disabled?: boolean
  checked?: boolean
  action?: () => void
  children?: AppMenuItem[]
  note?: boolean
}

export interface AppMenu {
  id: string
  label: string
  items: AppMenuItem[]
}

function MenuPanel({ anchor, nested, labelId, onKeyDown, onScroll, children }: {
  anchor: HTMLButtonElement | undefined
  nested: boolean
  labelId: string
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
  onScroll: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 44 })

  useLayoutEffect(() => {
    if (!anchor || !ref.current) return
    const bounds = anchor.getBoundingClientRect()
    const panel = ref.current.getBoundingClientRect()
    let left = nested ? bounds.right - 4 : bounds.left
    if (left + panel.width > window.innerWidth - 8) {
      left = nested ? bounds.left - panel.width + 4 : window.innerWidth - panel.width - 8
    }
    setPosition({
      left: Math.max(8, left),
      top: Math.max(48, Math.min(nested ? bounds.top - 5 : bounds.bottom + 4, window.innerHeight - panel.height - 8)),
    })
  }, [anchor, nested])

  return <div ref={ref} className="app-menu-panel" role="menu" aria-labelledby={labelId}
    style={position} onKeyDown={onKeyDown} onScroll={onScroll}>{children}</div>
}

export function AppMenuBar({ menus, label }: { menus: AppMenu[]; label: string }) {
  const [openPath, setOpenPath] = useState<string[]>([])
  const [focusedTop, setFocusedTop] = useState(menus[0]?.id)
  const rootRef = useRef<HTMLElement>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const firstMenuId = menus[0]?.id
  const pathKey = (path: string[]) => path.join('/')
  const buttonId = (path: string[]) => `app-menu-${path.join('-')}`
  const focus = (path: string[]) => buttons.current.get(pathKey(path))?.focus()

  function close(restoreFocus = false) {
    if (restoreFocus && openPath[0]) focus([openPath[0]])
    setOpenPath([])
  }

  useEffect(() => {
    if (!openPath.length) return
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpenPath([])
    }
    const dismiss = () => setOpenPath([])
    document.addEventListener('pointerdown', outside)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [openPath.length])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'F10' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      setOpenPath([])
      if (firstMenuId) buttons.current.get(firstMenuId)?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [firstMenuId])

  function open(path: string[], items: AppMenuItem[], last = false) {
    setOpenPath(path)
    const enabled = items.filter((item) => !item.disabled && !item.note)
    const next = last ? enabled.at(-1) : enabled[0]
    if (next) requestAnimationFrame(() => focus([...path, next.id]))
  }

  function switchTop(direction: number, expand: boolean) {
    const current = menus.findIndex((menu) => menu.id === (openPath[0] ?? focusedTop))
    const next = menus[(current + direction + menus.length) % menus.length]
    setFocusedTop(next.id)
    focus([next.id])
    if (expand) open([next.id], next.items)
  }

  function panelKeyDown(event: KeyboardEvent<HTMLDivElement>, path: string[], items: AppMenuItem[]) {
    event.stopPropagation()
    const enabled = items.filter((item) => !item.disabled && !item.note)
    const index = enabled.findIndex((item) => buttons.current.get(pathKey([...path, item.id])) === document.activeElement)
    const current = enabled[index]
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)
        : enabled[(index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]
      setOpenPath(path)
      if (next) focus([...path, next.id])
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (current?.children) open([...path, current.id], current.children)
      else if (path.length === 1) switchTop(1, true)
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      if (path.length > 1) {
        setOpenPath(path.slice(0, -1))
        focus(path)
      } else if (event.key === 'ArrowLeft') switchTop(-1, true)
      else close(true)
    } else if (event.key === 'Tab') {
      close(true)
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const ordered = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)]
      const next = ordered.find((item) => item.label.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()))
      if (next) {
        event.preventDefault()
        setOpenPath(path)
        focus([...path, next.id])
      }
    }
  }

  function renderPanel(path: string[], items: AppMenuItem[]) {
    return <MenuPanel anchor={buttons.current.get(pathKey(path))} nested={path.length > 1}
      labelId={buttonId(path)} onKeyDown={(event) => panelKeyDown(event, path, items)}
      onScroll={() => setOpenPath((current) => current.length > path.length ? path : current)}>
      {items.map((item) => {
        const itemPath = [...path, item.id]
        const expanded = openPath[path.length] === item.id
        if (item.note) return <p className="app-menu-note" key={item.id}>{item.label}</p>
        return <div key={item.id}>
          <button type="button" id={buttonId(itemPath)} ref={(button) => {
            if (button) buttons.current.set(pathKey(itemPath), button)
            else buttons.current.delete(pathKey(itemPath))
          }} role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={item.checked} disabled={item.disabled} tabIndex={-1}
            aria-haspopup={item.children ? 'menu' : undefined}
            aria-expanded={item.children ? expanded : undefined}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'mouse') return
              setOpenPath(item.children && !item.disabled ? itemPath : path)
              if (!item.disabled) event.currentTarget.focus()
            }}
            onClick={() => {
              if (item.children) {
                open(itemPath, item.children)
              } else {
                close(true)
                item.action?.()
              }
            }}>
            <span className="app-menu-check">{item.checked && <Check size={14} aria-hidden="true" />}</span>
            <span>{item.label}</span>
            {item.children && <ChevronRight className="app-menu-chevron" size={14} aria-hidden="true" />}
          </button>
          {item.children && expanded && renderPanel(itemPath, item.children)}
        </div>
      })}
    </MenuPanel>
  }

  return <nav className="app-menubar" ref={rootRef} role="menubar" aria-label={label}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpenPath([])
    }}>
    {menus.map((menu) => {
      const expanded = openPath[0] === menu.id
      return <div key={menu.id}>
        <button type="button" id={buttonId([menu.id])} ref={(button) => {
          if (button) buttons.current.set(menu.id, button)
          else buttons.current.delete(menu.id)
        }} role="menuitem" aria-haspopup="menu" aria-expanded={expanded}
          tabIndex={focusedTop === menu.id ? 0 : -1}
          onFocus={() => setFocusedTop(menu.id)}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse' && openPath.length) {
              setOpenPath([menu.id])
              event.currentTarget.focus()
            }
          }}
          onClick={() => expanded ? close() : open([menu.id], menu.items)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
              event.preventDefault()
              switchTop(event.key === 'ArrowRight' ? 1 : -1, Boolean(openPath.length))
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              open([menu.id], menu.items, event.key === 'ArrowUp')
            } else if (event.key === 'Escape') {
              event.preventDefault()
              close(true)
            } else if (event.key === 'Tab') close()
          }}>{menu.label}</button>
        {expanded && renderPanel([menu.id], menu.items)}
      </div>
    })}
  </nav>
}
