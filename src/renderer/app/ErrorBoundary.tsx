import React from "react";
import { CircleAlert, RotateCcw } from "lucide-react";

export type ErrorBoundaryState = { error: Error | null };

export function errorBoundaryMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  const text = typeof error === "string" ? error.trim() : "";
  return text || "界面渲染时发生未知错误。";
}

/**
 * 渲染进程错误边界：避免单个面板抛错后整个桌面窗口白屏。
 * 只捕获渲染与生命周期错误，不捕获事件回调里的异常。
 *
 * resetKey 用于在切换页面 / 切换被包裹的内容时清掉上一次捕获的错误。
 * 渲染进程用 hidden 切换页面而不是卸载，
 * 因此不重置的话，用户离开出错页面后再回来会一直看到旧的错误页。
 */
export class ErrorBoundary extends React.Component<
  {
    children: React.ReactNode;
    label?: string;
    onReset?: () => void;
    resetKey?: string | number;
  },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[renderer] 界面渲染失败", error, info.componentStack);
  }

  override componentDidUpdate(previous: { resetKey?: string | number }) {
    if (
      previous.resetKey !== this.props.resetKey &&
      this.state.error &&
      this.props.resetKey !== undefined
    ) {
      this.setState({ error: null });
    }
  }

  reset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const label = this.props.label || "当前界面";
    return (
      <div className="renderer-error-boundary" role="alert">
        <CircleAlert size={26} />
        <h2>{label}暂时无法显示</h2>
        <p>{errorBoundaryMessage(error)}</p>
        <p className="renderer-error-boundary-note">
          其他页面仍可继续使用。可以重试当前界面，或切换到其他页面。
        </p>
        <button type="button" className="button" onClick={this.reset}>
          <RotateCcw size={15} />
          重试当前界面
        </button>
      </div>
    );
  }
}
