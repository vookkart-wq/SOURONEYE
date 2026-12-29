import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, RefreshCw, Trash2 } from 'lucide-react';
import { copyToClipboard } from '@/lib/clipboard';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
  copied: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null,
    copied: false
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[SouronEye ErrorBoundary] Uncaught runtime exception:', error, errorInfo);
    this.setState({ errorInfo });
  }

  private handleClearCacheAndReload = () => {
    try {
      if (typeof window !== 'undefined') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (key.startsWith('souroneye_') || key.startsWith('hireradar_') || key.startsWith('supabase.'))) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => localStorage.removeItem(k));
        sessionStorage.clear();
      }
    } catch (e) {
      console.error('Failed to clear storage:', e);
    }
    window.location.href = window.location.pathname;
  };

  private handleReload = () => {
    window.location.reload();
  };

  private handleCopyError = async () => {
    const errorText = `Souron Eye Runtime Error:
${this.state.error?.toString() || 'Unknown Error'}

Stack:
${this.state.error?.stack || 'No stack'}

Component Stack:
${this.state.errorInfo?.componentStack || 'No component stack'}`;

    const ok = await copyToClipboard(errorText);
    if (ok) {
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 2000);
    }
  };

  public render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen bg-[#F8FAFC] text-[#1E293B] flex items-center justify-center p-6 font-sans">
          <div className="w-full max-w-2xl bg-white rounded-3xl border border-amber-200/90 shadow-xl p-8 space-y-6">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-amber-100 border border-amber-300/80 flex items-center justify-center text-amber-700 shrink-0">
                <AlertTriangle className="w-6 h-6 stroke-[2.2]" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-[#1E293B] tracking-tight">
                  Souron Eye Workspace Encountered an Error
                </h1>
                <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                  A client-side runtime exception occurred during rendering. You can reload the page or clear local cached data to restore normal operation.
                </p>
              </div>
            </div>

            <div className="bg-[#FFFBEB] border border-amber-200/90 rounded-2xl p-4 text-xs font-mono text-amber-950 overflow-x-auto space-y-2">
              <div className="font-bold text-amber-900">
                {this.state.error?.name || 'Error'}: {this.state.error?.message || 'Unknown Exception'}
              </div>
              {this.state.error?.stack && (
                <div className="text-[11px] text-amber-800/80 max-h-40 overflow-y-auto whitespace-pre font-mono pt-2 border-t border-amber-200/60">
                  {this.state.error.stack}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={this.handleReload}
                  className="px-4 py-2.5 rounded-xl btn-amber-primary text-xs shadow-xs flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reload Page</span>
                </button>

                <button
                  type="button"
                  onClick={this.handleClearCacheAndReload}
                  className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-amber-200/80 text-amber-900 font-medium text-xs shadow-2xs flex items-center gap-2 cursor-pointer transition-all"
                >
                  <Trash2 className="w-3.5 h-3.5 text-amber-600" />
                  <span>Clear Stale Cache &amp; Reset</span>
                </button>
              </div>

              <button
                type="button"
                onClick={this.handleCopyError}
                className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium text-xs flex items-center gap-1.5 cursor-pointer transition-all"
              >
                {this.state.copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>Copy Error</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
