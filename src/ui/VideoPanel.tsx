import { useEffect, useRef } from 'react';
import { destroyPlayer, mountPlayer, useVideo } from '../youtube/video';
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

  return (
    <div className={cls('video-panel', `size-${size}`)}>
      <div className="video-frame" ref={ref} />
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
