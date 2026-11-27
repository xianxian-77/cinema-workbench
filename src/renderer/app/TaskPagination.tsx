import { ChevronLeft, ChevronRight } from 'lucide-react';
import { TASKS_PER_PAGE } from '../../shared/task-center-state';

export function TaskPagination({page, pageCount, onChange, disabled = false, label = '任务分页'}: {page: number; pageCount: number; onChange: (page: number) => void; disabled?: boolean; label?: string}) {
  if (pageCount <= 1) return null;
  return <nav className="task-center-pagination" aria-label={label}><button type="button" className="button" disabled={disabled || page === 1} onClick={() => onChange(page - 1)}><ChevronLeft size={14} />上一页</button><span aria-live="polite">第 {page} / {pageCount} 页 · 每页 {TASKS_PER_PAGE} 项</span><button type="button" className="button" disabled={disabled || page === pageCount} onClick={() => onChange(page + 1)}>下一页<ChevronRight size={14} /></button></nav>;
}
