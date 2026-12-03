import { useEffect, useRef } from 'react';
import { destroyPlayer, hideVideo, mountPlayer, showVideo, useVideo } from '../youtube/video';
import { cls } from './common';

/**
 * YouTube の埋め込みプレーヤー（playsinline）。
 * プレーヤーの上には何も重ねない（YouTube の規約）。エラーの説明はプレーヤーの下に出す。
 */
export function VideoPanel({ videoId, url }: { videoId: string; url: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useVideo((s) => s.size);
  const error = useVideo((s) => s.error);

  useEffect(() => {
    if (ref.current) void mountPlayer(ref.current, videoId);
    return () => destroyPlayer();
  }, [videoId]);

  const hidden = size === 'hidden';
  return (
    <div className={cls('video-panel', `size-${size}`)}>
      <div className="video-frame" ref={ref} />
      {/* 動画の下（プレーヤーには重ねない）に、隠す・表示するボタン */}
      <button
        className="video-toggle"
        onClick={hidden ? showVideo : hideVideo}
        aria-label={hidden ? '動画を表示する' : '動画を隠す'}
      >
        {hidden ? '▼ 動画を表示' : '▲ 動画を隠す'}
      </button>
      {error && (
        <div className="video-error" role="alert">
          <p>{error}</p>
          <a href={url} target="_blank" rel="noopener noreferrer">
            YouTube で開く
          </a>
        </div>
      )}
    </div>
  );
}
