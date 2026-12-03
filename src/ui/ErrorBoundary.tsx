import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/**
 * 画面の描画中に例外が起きたとき、真っ白にせず内容を表示する。
 * 曲データは端末内に保存済みなので、再読み込みすれば続きから使える。
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="splash">
        <p>
          <b>エラーが起きました</b>
        </p>
        <p>保存済みの曲は消えていません。再読み込みしてください。</p>
        <pre className="error-detail">{`${error.name}: ${error.message}`}</pre>
        <button className="btn primary" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    );
  }
}
