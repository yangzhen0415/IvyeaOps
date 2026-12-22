import { useMemo, useRef, useState, useEffect } from 'react'
import { useStore, reuseConfig, editOutputs, removeTask } from '../store'
import { matchesTaskHistoryFilters } from '../lib/taskHistory'
import TaskCard from './TaskCard'
import type { TaskRecord } from '../types'
import { getTaskHistoryCategory } from '../lib/taskHistory'

// Each generate click is one section, newest submission first. Inside a section the
// cards keep their planning order.
type PlanGroup = 'listing' | 'premium' | 'mobile' | 'standard'

function getPlanGroup(task: TaskRecord): PlanGroup {
  // inferWorkflow() fills in workflow from the prompt for older tasks that have no category.
  if (getTaskHistoryCategory(task).workflow !== 'amazon-aplus') return 'listing'
  const type = task.category?.aPlusType ?? getTaskHistoryCategory(task).aPlusType
  if (type === 'premium') return 'premium'
  if (type === 'mobile') return 'mobile'
  return 'standard'
}

function getSlotOrdinal(slot: string): number {
  const digits = /(\d+)$/.exec(slot)?.[1]
  return digits ? Number(digits) : 1
}

function getTaskSequence(task: { category?: { workflow?: string; amazonSlot?: string; aPlusType?: string; planSummary?: string; planOrder?: number } | null }): { prefix: string; ordinal: number; shortName: string } {
  const slot = task.category?.amazonSlot ?? ''
  const isMain = slot.toUpperCase() === 'MAIN'
  const ordinal = task.category?.planOrder != null
    ? task.category.planOrder + 1
    : isMain ? 1 : getSlotOrdinal(slot) + 1
  // planOrder is the position in the planning panel; slot digits are only a fallback.
  // Prefer the summary captured at submit time; fall back to the slot-derived name.
  const shortName = task.category?.planSummary || (isMain ? '白底主图' : `附图 ${getSlotOrdinal(slot)}`)
  return { prefix: isMain || ordinal === 1 ? 'KV' : 'KV', ordinal, shortName }
}

// A "batch" is one planning round: every task submitted within 2 minutes of the first one.
// Each batch is numbered 1..N on its own, so re-generating the same plan does not show
// three cards all labelled "第 2 张".
const BATCH_WINDOW_MS = 2 * 60 * 1000

function groupByBatch(taskList: TaskRecord[]): TaskRecord[][] {
  const sorted = [...taskList].sort((a, b) => a.createdAt - b.createdAt)
  const batches: TaskRecord[][] = []
  for (const task of sorted) {
    const last = batches[batches.length - 1]
    if (last && task.createdAt - last[0].createdAt <= BATCH_WINDOW_MS) last.push(task)
    else batches.push([task])
  }
  return batches.reverse() // newest batch first
}

export default function TaskGrid() {
  const tasks = useStore((s) => s.tasks)
  const searchQuery = useStore((s) => s.searchQuery)
  const filterStatus = useStore((s) => s.filterStatus)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const filterProductTitle = useStore((s) => s.filterProductTitle)
  const filterWorkflow = useStore((s) => s.filterWorkflow)
  const filterAspect = useStore((s) => s.filterAspect)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const selectedTaskIds = useStore((s) => s.selectedTaskIds)
  const setSelectedTaskIds = useStore((s) => s.setSelectedTaskIds)
  const clearSelection = useStore((s) => s.clearSelection)
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [selectionBox, setSelectionBox] = useState<{ startPageX: number; startPageY: number; currentPageX: number; currentPageY: number } | null>(null)
  const dragStart = useRef<{ pageX: number; pageY: number } | null>(null)
  const lastClientPoint = useRef<{ x: number; y: number } | null>(null)
  const hasDragged = useRef(false)
  const isDragging = useRef(false)
  const dragScrollIntervalRef = useRef<number | null>(null)
  const dragScrollDirectionRef = useRef<-1 | 1 | null>(null)
  const lastToastTimeRef = useRef(0)
  const suppressClickUntil = useRef(0)
  const startedOnCard = useRef(false)
  const startedWithCtrl = useRef(false)
  const initialSelection = useRef<string[]>([])
  const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform)

  const filteredTasks = useMemo(() => {
    const sorted = [...tasks].sort((a, b) => b.createdAt - a.createdAt)
    
    return sorted.filter((task) => matchesTaskHistoryFilters(task, {
      searchQuery,
      filterStatus,
      filterFavorite,
      filterProductTitle,
      filterWorkflow,
      filterAspect,
    }))
  }, [tasks, searchQuery, filterStatus, filterFavorite, filterProductTitle, filterWorkflow, filterAspect])

  const handleDelete = (task: typeof tasks[0]) => {
    setConfirmDialog({
      title: '删除记录',
      message: '确定要删除这条记录吗？关联的图片资源也会被清理（如果没有其他任务引用）。',
      action: () => removeTask(task),
    })
  }

  const getPagePoint = (clientX: number, clientY: number) => ({
    pageX: clientX + window.scrollX,
    pageY: clientY + window.scrollY,
  })

  const beginSelection = (target: HTMLElement, clientX: number, clientY: number, isCtrl: boolean) => {
    const point = getPagePoint(clientX, clientY)

    startedOnCard.current = Boolean(target.closest('.task-card-wrapper'))
    startedWithCtrl.current = isCtrl
    initialSelection.current = [...useStore.getState().selectedTaskIds]

    isDragging.current = true
    hasDragged.current = false
    dragStart.current = point
    lastClientPoint.current = { x: clientX, y: clientY }
    document.body.classList.add('select-none')
    document.body.classList.add('drag-selecting')
    setSelectionBox({
      startPageX: point.pageX,
      startPageY: point.pageY,
      currentPageX: point.pageX,
      currentPageY: point.pageY,
    })
  }

  const updateSelectionFromPoint = (pageX: number, pageY: number) => {
    const start = dragStart.current
    if (!start || !gridRef.current) return

    const minX = Math.min(start.pageX, pageX)
    const maxX = Math.max(start.pageX, pageX)
    const minY = Math.min(start.pageY, pageY)
    const maxY = Math.max(start.pageY, pageY)

    const cards = gridRef.current.querySelectorAll('.task-card-wrapper')
    const newSelected = new Set(initialSelection.current)
    const initialSelected = new Set(initialSelection.current)

    cards.forEach((card) => {
      const rect = card.getBoundingClientRect()
      const taskId = card.getAttribute('data-task-id')
      if (!taskId) return

      const cardLeft = rect.left + window.scrollX
      const cardRight = rect.right + window.scrollX
      const cardTop = rect.top + window.scrollY
      const cardBottom = rect.bottom + window.scrollY

      const isIntersecting =
        minX < cardRight && maxX > cardLeft && minY < cardBottom && maxY > cardTop

      if (isIntersecting) {
        if (initialSelected.has(taskId)) {
          newSelected.delete(taskId)
        } else {
          newSelected.add(taskId)
        }
      } else if (!initialSelected.has(taskId)) {
        newSelected.delete(taskId)
      }
    })

    setSelectedTaskIds(Array.from(newSelected))
  }

  useEffect(() => {
    const stopDragScroll = () => {
      if (dragScrollIntervalRef.current) {
        clearInterval(dragScrollIntervalRef.current)
        dragScrollIntervalRef.current = null
      }
      dragScrollDirectionRef.current = null
    }

    const startDragScroll = (direction: -1 | 1) => {
      if (dragScrollIntervalRef.current && dragScrollDirectionRef.current === direction) return
      stopDragScroll()
      dragScrollDirectionRef.current = direction
      dragScrollIntervalRef.current = window.setInterval(() => {
        window.scrollBy({ top: direction * 15, behavior: 'instant' })
      }, 16)
    }

    const endSelection = (clearEmptySurfaceClick = false, suppressClick = false) => {
      if (isDragging.current) {
        document.body.classList.remove('select-none')
        document.body.classList.remove('drag-selecting')
      }
      if (isDragging.current && clearEmptySurfaceClick && !hasDragged.current && !startedOnCard.current && !startedWithCtrl.current) {
        clearSelection()
      }
      if (isDragging.current && suppressClick && hasDragged.current) {
        suppressClickUntil.current = Date.now() + 250
      }
      stopDragScroll()
      isDragging.current = false
      dragStart.current = null
      lastClientPoint.current = null
      setSelectionBox(null)
    }

    const getEventElement = (e: MouseEvent) => {
      if (e.target instanceof Element) return e.target
      return document.elementFromPoint(e.clientX, e.clientY)
    }

    const handleDocumentMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = getEventElement(e)
      if (!target) return
      if (!target.closest('[data-drag-select-surface]')) return
      if (target.closest('[data-input-bar]')) return
      if (target.closest('[data-no-drag-select], [data-lightbox-root]')) return
      if (target.closest('button, a, input, textarea, select')) return

      const isCtrl = isMac ? e.metaKey : e.ctrlKey
      beginSelection(target as HTMLElement, e.clientX, e.clientY, isCtrl)
      e.preventDefault()
    }

    const handleDocumentMouseMove = (e: MouseEvent) => {
      if (!isDragging.current || !dragStart.current) return

      const start = dragStart.current
      const point = getPagePoint(e.clientX, e.clientY)
      lastClientPoint.current = { x: e.clientX, y: e.clientY }
      const distance = Math.hypot(point.pageX - start.pageX, point.pageY - start.pageY)
      if (distance < 6 && !hasDragged.current) return

      hasDragged.current = true
      setSelectionBox({
        startPageX: start.pageX,
        startPageY: start.pageY,
        currentPageX: point.pageX,
        currentPageY: point.pageY,
      })
      updateSelectionFromPoint(point.pageX, point.pageY)
      e.preventDefault()

      const scrollThreshold = 40
      if (e.clientY < scrollThreshold) {
        startDragScroll(-1)
      } else if (e.clientY > window.innerHeight - scrollThreshold) {
        startDragScroll(1)
      } else {
        stopDragScroll()
      }
    }

    const handleDocumentScroll = () => {
      if (!isDragging.current || !dragStart.current || !lastClientPoint.current || !hasDragged.current) return

      const point = getPagePoint(lastClientPoint.current.x, lastClientPoint.current.y)
      const start = dragStart.current
      setSelectionBox({
        startPageX: start.pageX,
        startPageY: start.pageY,
        currentPageX: point.pageX,
        currentPageY: point.pageY,
      })
      updateSelectionFromPoint(point.pageX, point.pageY)
    }

    const handleDocumentWheel = (e: WheelEvent) => {
      if (!isDragging.current) return
      if ((e.buttons & 1) === 0) {
        endSelection()
        return
      }
      if (!hasDragged.current) return
      if (!e.ctrlKey && !e.metaKey) return

      e.preventDefault()
      const now = Date.now()
      if (now - lastToastTimeRef.current > 3000) {
        lastToastTimeRef.current = now
        const keyName = isMac ? '⌘' : 'Ctrl'
        useStore.getState().showToast(`松开 ${keyName} 键使用滚轮，或拖至边缘自动滚动`, 'info')
      }
    }

    const handleDocumentMouseUp = () => {
      endSelection(true, true)
    }

    document.addEventListener('mousedown', handleDocumentMouseDown, true)
    document.addEventListener('mousemove', handleDocumentMouseMove, true)
    document.addEventListener('mouseup', handleDocumentMouseUp, true)
    document.addEventListener('wheel', handleDocumentWheel, { capture: true, passive: false })
    window.addEventListener('scroll', handleDocumentScroll, true)
    return () => {
      stopDragScroll()
      document.removeEventListener('mousedown', handleDocumentMouseDown, true)
      document.removeEventListener('mousemove', handleDocumentMouseMove, true)
      document.removeEventListener('mouseup', handleDocumentMouseUp, true)
      document.removeEventListener('wheel', handleDocumentWheel, true)
      window.removeEventListener('scroll', handleDocumentScroll, true)
    }
  }, [clearSelection, isMac])

  if (!filteredTasks.length) {
    return (
      <div className="text-center py-20 text-gray-400 dark:text-gray-500">
        {searchQuery || filterFavorite || filterStatus !== 'all' || filterProductTitle || filterWorkflow !== 'all' || filterAspect !== 'all' ? (
          <p className="text-sm">没有找到匹配的记录</p>
        ) : (
          <>
            <svg
              className="w-16 h-16 mx-auto mb-4 text-gray-200 dark:text-gray-700"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            <p className="text-sm">输入提示词开始生成图片</p>
          </>
        )}
      </div>
    )
  }

  return (
    <div 
      ref={rootRef}
      data-task-grid-root
      className="relative min-h-[50vh]"
    >
      <div ref={gridRef} className="pb-10">
        {(() => {
          // History follows submission order, newest first. A batch is one generate click;
          // the batch that was submitted last is always at the top, whatever its plan type.
          const batches = groupByBatch(filteredTasks)
          return batches.map((batch, batchIndex) => {
            const ordered = [...batch].sort((a, b) => getTaskSequence(a).ordinal - getTaskSequence(b).ordinal)
            const label = getPlanGroup(batch[0]) === 'listing' ? '主副图'
              : getPlanGroup(batch[0]) === 'premium' ? '高级A+'
              : getPlanGroup(batch[0]) === 'mobile' ? '手机A+' : '标准A+'
            const mixed = new Set(batch.map((task) => getPlanGroup(task))).size > 1
            return (
              <section key={batch[0]?.id ?? batchIndex} className="mb-8 last:mb-0">
                <div className="mb-3 flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-100">{mixed ? '本次生成' : label}</h3>
                  <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-500 dark:bg-white/[0.06] dark:text-gray-400">
                    {batch.length} 张
                  </span>
                  <span className="text-[11px] text-gray-400 dark:text-gray-500">
                    {(() => {
                      const done = batch.map((task) => task.finishedAt ?? 0).filter(Boolean)
                      const stamp = done.length ? Math.max(...done) : Math.max(...batch.map((task) => task.createdAt))
                      return new Date(stamp).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                    })()}
                  </span>
                  <div className="h-px flex-1 bg-gray-100 dark:bg-white/[0.06]" />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {ordered.map((task) => (
                    <div key={task.id} className="task-card-wrapper" data-task-id={task.id}>
                      <TaskCard
                        task={task}
                        stackedPreview
                        sequenceLabel={`${getTaskSequence(task).ordinal}`}
                        sequenceShortName={getTaskSequence(task).shortName}
                        onClick={(e) => {
                          if (Date.now() < suppressClickUntil.current) {
                            e.preventDefault()
                            return
                          }
                          suppressClickUntil.current = 0
                          const isCtrl = isMac ? e.metaKey : e.ctrlKey
                          if (isCtrl) {
                            useStore.getState().toggleTaskSelection(task.id)
                            return
                          }

                          setDetailTaskId(task.id)
                        }}
                        onReuse={() => reuseConfig(task)}
                        onEditOutputs={() => editOutputs(task)}
                        onDelete={() => handleDelete(task)}
                        isSelected={selectedTaskIds.includes(task.id)}
                      />
                    </div>
                  ))}
                </div>
              </section>
            )
          })
        })()}
      </div>      {selectionBox && (
        <div
          className="fixed bg-blue-500/20 border border-blue-500/50 pointer-events-none z-[30]"
          style={{
            left: Math.min(selectionBox.startPageX, selectionBox.currentPageX) - window.scrollX,
            top: Math.min(selectionBox.startPageY, selectionBox.currentPageY) - window.scrollY,
            width: Math.abs(selectionBox.currentPageX - selectionBox.startPageX),
            height: Math.abs(selectionBox.currentPageY - selectionBox.startPageY),
          }}
        />
      )}
    </div>
  )
}
