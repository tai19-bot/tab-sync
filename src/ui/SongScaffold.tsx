import type { ReactNode } from 'react';
import { songDisplayTitle } from '../model/song';
import { hasTempoChanges } from '../model/tempo';
import type { Song } from '../model/types';
import { useTransport } from '../playback/transport';
import { useEditor } from '../state/editor';
import { updateSettings } from '../state/settings';
import { cls } from './common';
import { navigate } from './router';
import { TabView } from './TabView';
import { LoopBar, TransportBar } from './TransportBar';
import type { SongLayout } from './useSongLayout';
import { useTabFollow } from './useTabFollow';
import { VideoPanel } from './VideoPanel';

interface Props {
  song: Song;
  layout: SongLayout;
  /** 画面全体に足すクラス（pad-closed・is-shared など） */
  className?: string | false;
  backLabel: string;
  /** 曲名を押したときの動作。無ければ曲名は押せない */
  onTitleClick?: () => void;
  /** 曲名の下の行の先頭（保存・同期の状態、アーティスト名など。末尾の「・」まで含める） */
  status: ReactNode;
  /** ヘッダー右端に足すボタン（再生中に隠す設定のときは出さない） */
  headerExtra?: ReactNode;
  onMeasureMenu?: (mi: number) => void;
  /** TAB 譜の最後に付けるもの（小節を足すボタン） */
  tabFooter?: ReactNode;
  /** TAB 譜の下に出すバー。横向きのときは左の列（動画の下）に入れる */
  bottomBar?: ReactNode;
  /** TAB 譜の下（入力パッド・シートなど） */
  children?: ReactNode;
}

/**
 * 曲の画面の共通の骨組み（自分の曲の画面と、共有リンクで開いた画面で同じ）:
 * ヘッダー、動画と再生バー、A–B リピート、TAB 譜（スクロールの追従つき）。
 */
export function SongScaffold({
  song,
  layout,
  className,
  backLabel,
  onTitleClick,
  status,
  headerExtra,
  onMeasureMenu,
  tabFooter,
  bottomBar,
  children,
}: Props) {
  const { landscape, horizontal, mini, focus, dense } = layout;
  const cursor = useEditor((s) => s.cursor);
  const chordTarget = useEditor((s) => s.chordTarget);
  const padMode = useEditor((s) => s.padMode);
  const loopOpen = useTransport((s) => s.loopOpen);
  const follow = useTabFollow({ cursor, chordTarget, padMode, horizontal });

  const title = (
    <>
      <span className="header-title-main">{songDisplayTitle(song)}</span>
      <span className="header-title-sub">
        {status}
        {song.timeSig}・BPM {song.bpm}
        {hasTempoChanges(song) ? '〜（変化あり）' : ''}
      </span>
    </>
  );
  const loopBar = loopOpen && !focus && <LoopBar measureCount={song.measures.length} />;

  return (
    <div
      className={cls('page song-page', mini && 'is-mini', landscape && 'is-landscape', focus && 'is-focus', className)}
    >
      <header className="app-header">
        <button className="icon-btn" onClick={() => navigate({ name: 'list' })} aria-label={backLabel}>
          ←
        </button>
        {onTitleClick ? (
          <button className="header-title" onClick={onTitleClick}>
            {title}
          </button>
        ) : (
          <div className="header-title">{title}</div>
        )}
        {!focus && (
          <>
            <button
              className="flow-toggle"
              onClick={() => updateSettings({ tabFlow: horizontal ? 'wrap' : 'horizontal' })}
              aria-label={horizontal ? 'TAB譜を折り返して縦にスクロールする' : 'TAB譜を1行にして横に流す'}
            >
              {horizontal ? '⇅ 縦に並べる' : '⇆ 横に流す'}
            </button>
            {headerExtra}
          </>
        )}
      </header>

      {/* 動画は常に同じ位置（最初の子）に置く。レイアウトを切り替えてもプレーヤーを作り直さないため */}
      <div className={cls('top-block', (mini || landscape) && 'is-mini')}>
        {song.youtube && <VideoPanel videoId={song.youtube.videoId} url={song.youtube.url} />}
        <TransportBar mini={mini || landscape} focus={focus} />
        {landscape && loopBar}
        {landscape && bottomBar}
      </div>
      {!landscape && loopBar}

      <main
        className={cls('tab-scroll', horizontal && 'is-horizontal')}
        onTouchStart={follow.onTouchStart}
        onWheel={follow.onWheel}
      >
        <TabView
          onMeasureMenu={onMeasureMenu}
          horizontal={horizontal}
          dense={dense}
          trailing={horizontal ? tabFooter : undefined}
        />
        {!horizontal && tabFooter}
      </main>

      {!landscape && bottomBar}
      {children}
    </div>
  );
}
