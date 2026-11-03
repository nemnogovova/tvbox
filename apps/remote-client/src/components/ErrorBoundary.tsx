import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

/**
 * One broken screen must never take the whole remote down (a black page with no way back):
 * the error stays inside its part of the screen, the navigation and the remote keep working.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[remote] screen crashed', error, info.componentStack);
  }

  componentDidUpdate(prev: { resetKey?: unknown }) {
    // another tab / page: try again
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="panel flex flex-col items-center px-6 py-10 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-warn/15 text-warn">
          <AlertTriangle size={24} />
        </span>
        <h2 className="mt-4 text-lg font-extrabold">Этот экран не открылся</h2>
        <p className="mt-1 max-w-xs text-sm text-fg-muted">Остальное работает. Попробуйте ещё раз — или обновите TVBox на телевизоре, если это повторяется.</p>
        <button className="btn-soft mt-5" onClick={() => this.setState({ error: null })}>
          <RotateCw size={16} /> Попробовать снова
        </button>
      </div>
    );
  }
}
