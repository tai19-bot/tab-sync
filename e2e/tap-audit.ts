/**
 * タップ領域の検査（iPhone での押し間違い対策）。
 *
 * 画面に見えていて押せるもの（button / select / input / textarea / a[href]）と、
 * TAB のタップ領域（.seg-chords = コード欄、.seg-strings = 弦の欄）について:
 *  1. 中央と各辺の 2px 内側を document.elementFromPoint で調べ、そのもの自身（か子要素）に当たるか
 *     （= 他の物が上に重なっていないか）
 *  2. 2つが横に 8px 超重なる（上下に並ぶ）なら、縦に 4px 以上離れているか
 *     2つが縦に 8px 超重なる（左右に並ぶ）なら、横に 3px 以上離れているか
 *     （セグメント .src-switch / .seg-control の中は 2px でよい）
 *  3. ページが横にはみ出していないか（document.documentElement.scrollWidth <= 画面の幅）
 *
 * スクロール枠（.tab-scroll / .palette-scroll / .top-block / 横向きの .pad / .seg-head / シートなど、
 * overflow で切り取る祖先）で一部でも隠れているもの、スクロールして固定ヘッダー（sticky）の下に
 * 入っているものは検査しない（スクロールを動かして全体を検査する auditScrolling を使う）。
 */
import type { Page } from '@playwright/test';

export interface AuditOptions {
  /** 横に重なる（上下に並ぶ）2つの、縦の最小間隔 */
  minVGap?: number;
  /** 縦に重なる（左右に並ぶ）2つの、横の最小間隔 */
  minHGap?: number;
  /** セグメント（.src-switch / .seg-control）の中のボタン同士の最小間隔 */
  segmentedGap?: number;
  /** これより大きく重なっていれば「並んでいる」とみなす */
  alignThreshold?: number;
}

export interface Violation {
  /** 重複を除くためのキー（座標を含まない） */
  key: string;
  message: string;
}

export interface AuditResult {
  /** 検査したものの数 */
  checked: number;
  /** 一部が隠れていて飛ばした数 */
  skippedClipped: number;
  violations: Violation[];
  /** 横にはみ出していればその説明 */
  overflow: string | null;
}

type Opts = Required<AuditOptions> & { vw: number; vh: number };

/** ページの中で実行する検査本体（page.evaluate に渡すので自己完結させること） */
function auditInPage(o: Opts): AuditResult {
  const SEL = 'button, select, input:not([type="hidden"]), textarea, a[href], [role="button"]';
  const AREA_SEL = '.seg-chords, .seg-strings';
  const SEGMENTED = '.src-switch, .seg-control';
  const TOL = 0.5;

  type Rect = { left: number; top: number; right: number; bottom: number };

  const describe = (el: Element | null): string => {
    if (!el) return '(何もない)';
    const h = el as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const cls = typeof h.className === 'string' && h.className.trim() ? '.' + h.className.trim().split(/\s+/).join('.') : '';
    let name = h.getAttribute('aria-label') ?? '';
    if (!name) name = (h.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!name) name = h.getAttribute('placeholder') ?? (h as HTMLInputElement).type ?? '';
    const seg = h.closest<HTMLElement>('.seg');
    const list = h.closest('.menu-list');
    const where = seg ? ` [${Number(seg.dataset.mi) + 1}小節目]` : list ? ' (.menu-list)' : '';
    return `${tag}${h.id ? '#' + h.id : ''}${cls}「${name}」${where}`;
  };
  const fmt = (r: Rect) => `(${Math.round(r.left)},${Math.round(r.top)})-(${Math.round(r.right)},${Math.round(r.bottom)})`;
  const isClipper = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
  };
  /** 一番近いスクロールする祖先（overflow: auto / scroll） */
  const scrollParent = (el: Element): Element | null => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/auto|scroll/.test(cs.overflowX) || /auto|scroll/.test(cs.overflowY)) return p;
    }
    return null;
  };
  const intersects = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // シートが開いていれば、一番上のシートの中だけを調べる（後ろは暗幕で押せない）
  const backs = document.querySelectorAll('.sheet-backdrop');
  const scope: ParentNode = backs.length ? (backs[backs.length - 1].querySelector('.sheet') ?? document) : document;

  // スクロールした枠の中で「貼り付いている」sticky 要素（その下に入ったものは押せないが、正しい動き）
  const stuck: { el: Element; container: Element | null; r: Rect }[] = [];
  for (const el of document.querySelectorAll('*')) {
    if (getComputedStyle(el).position !== 'sticky') continue;
    const container = scrollParent(el);
    if (!container || (container.scrollTop < 1 && container.scrollLeft < 1)) continue;
    stuck.push({ el, container, r: el.getBoundingClientRect() });
  }

  type T = { el: HTMLElement; area: boolean; r: Rect; label: string };
  const targets: T[] = [];
  let skippedClipped = 0;

  const candidates = [
    ...[...scope.querySelectorAll<HTMLElement>(SEL)].map((el) => ({ el, area: false })),
    ...[...scope.querySelectorAll<HTMLElement>(AREA_SEL)].map((el) => ({ el, area: true })),
  ];
  for (const { el, area } of candidates) {
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
    if (el.closest('[hidden], [inert]')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility !== 'visible' || cs.pointerEvents === 'none' || Number(cs.opacity) === 0) continue;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) continue;
    const r: Rect = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };

    // 見えている範囲 = 画面 ∩ overflow で切り取る祖先（position: fixed より外の祖先は除く）
    const vis: Rect = { left: 0, top: 0, right: o.vw, bottom: o.vh };
    let fixed = cs.position === 'fixed';
    for (let p = el.parentElement; p && !fixed && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      if (pcs.overflowX !== 'visible' || pcs.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect();
        const l = pr.left + p.clientLeft;
        const t = pr.top + p.clientTop;
        vis.left = Math.max(vis.left, l);
        vis.top = Math.max(vis.top, t);
        vis.right = Math.min(vis.right, l + p.clientWidth);
        vis.bottom = Math.min(vis.bottom, t + p.clientHeight);
      }
      if (pcs.position === 'fixed') fixed = true;
    }
    const partlyVisible = intersects(r, vis);
    if (!partlyVisible) continue;
    let clipped = r.left < vis.left - 1 || r.top < vis.top - 1 || r.right > vis.right + 1 || r.bottom > vis.bottom + 1;
    if (!clipped) {
      const sp = scrollParent(el);
      clipped = stuck.some((s) => s.container === sp && !s.el.contains(el) && !el.contains(s.el) && intersects(s.r, r));
    }
    if (clipped) {
      skippedClipped++;
      continue;
    }
    targets.push({ el, area, r, label: describe(el) });
  }

  const violations: Violation[] = [];

  // 1. 他の物が上に重なっていないか
  for (const t of targets) {
    const { r } = t;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const pts: [string, number, number][] = [
      ['中央', cx, cy],
      ['左端', r.left + 2, cy],
      ['右端', r.right - 2, cy],
      ['上端', cx, r.top + 2],
      ['下端', cx, r.bottom - 2],
    ];
    for (const [name, x, y] of pts) {
      const hit = document.elementFromPoint(x, y);
      if (hit && (hit === t.el || t.el.contains(hit))) continue;
      const owner = hit?.closest(SEL) ?? hit?.closest(AREA_SEL) ?? null;
      const by = describe(hit) + (owner && owner !== hit ? `（${describe(owner)} の一部）` : '');
      violations.push({
        key: `cover|${t.label}|${by}`,
        message: `[重なり] ${t.label} ${fmt(r)} の${name}(${Math.round(x)},${Math.round(y)})を押すと ${by} に当たる`,
      });
      break;
    }
  }

  // 2. 隣り合うものの間隔
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const a = targets[i];
      const b = targets[j];
      if (a.area && b.area) continue; // コード欄と弦の欄・隣の小節同士は、くっついているのが正しい
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const segmented = a.el.parentElement === b.el.parentElement && !!a.el.parentElement?.matches(SEGMENTED);
      const minV = segmented ? o.segmentedGap : o.minVGap;
      const minH = segmented ? o.segmentedGap : o.minHGap;
      const hO = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const vO = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      const pair = `${a.label} ${fmt(a.r)} と ${b.label} ${fmt(b.r)}`;
      const key = [a.label, b.label].sort().join('|');
      if (hO > o.alignThreshold && vO > o.alignThreshold) {
        violations.push({ key: `overlap|${key}`, message: `[範囲が重なる] ${pair} が ${hO.toFixed(1)}×${vO.toFixed(1)}px 重なっている` });
      } else if (hO > o.alignThreshold && -vO < minV - TOL) {
        violations.push({ key: `vgap|${key}`, message: `[上下の間隔] ${pair} の間が ${(-vO).toFixed(1)}px（${minV}px 以上必要）` });
      } else if (vO > o.alignThreshold && -hO < minH - TOL) {
        violations.push({ key: `hgap|${key}`, message: `[左右の間隔] ${pair} の間が ${(-hO).toFixed(1)}px（${minH}px 以上必要）` });
      }
    }
  }

  // 3. 横のはみ出し（はみ出している一番内側の要素を、原因の候補として挙げる）
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  let overflow: string | null = null;
  if (sw > o.vw + 0.5) {
    const outside = [...document.body.querySelectorAll('*')].filter((el) => {
      if (el.getBoundingClientRect().right <= o.vw + 0.5) return false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (getComputedStyle(p).overflowX !== 'visible') return false; // スクロール枠の中は問題ない
      }
      return true;
    });
    const leaves = outside.filter((el) => !outside.some((x) => x !== el && el.contains(x)));
    overflow =
      `ページの幅 ${sw}px が画面の幅 ${o.vw}px より広い（横にはみ出している）。はみ出している要素: ` +
      leaves
        .slice(0, 6)
        .map((el) => `${describe(el)} 右端 ${Math.round(el.getBoundingClientRect().right)}px`)
        .join(' / ');
  }

  return { checked: targets.length, skippedClipped, violations, overflow };
}

export async function auditTapTargets(page: Page, opts: AuditOptions = {}): Promise<AuditResult> {
  const vp = page.viewportSize()!;
  return page.evaluate(auditInPage, {
    minVGap: opts.minVGap ?? 4,
    minHGap: opts.minHGap ?? 3,
    segmentedGap: opts.segmentedGap ?? 2,
    alignThreshold: opts.alignThreshold ?? 8,
    vw: vp.width,
    vh: vp.height,
  });
}

/**
 * スクロール枠を少しずつ動かしながら検査する（枠の外に隠れていたものも検査できるように）。
 * 枠が無い・スクロールできないときは今の状態で1回だけ。最後に元の位置へ戻す。
 */
export async function auditScrolling(
  page: Page,
  scrollSelector: string | null,
  opts: AuditOptions & { maxPositions?: number } = {},
): Promise<AuditResult> {
  const merged: AuditResult = { checked: 0, skippedClipped: 0, violations: [], overflow: null };
  const seen = new Set<string>();
  const add = (r: AuditResult) => {
    merged.checked += r.checked;
    merged.skippedClipped += r.skippedClipped;
    merged.overflow ??= r.overflow;
    for (const v of r.violations) {
      if (seen.has(v.key)) continue;
      seen.add(v.key);
      merged.violations.push(v);
    }
  };

  const info = scrollSelector
    ? await page.evaluate((sel) => {
        const el = [...document.querySelectorAll<HTMLElement>(sel)].pop();
        if (!el) return null;
        return {
          top: el.scrollTop,
          left: el.scrollLeft,
          maxTop: el.scrollHeight - el.clientHeight,
          maxLeft: el.scrollWidth - el.clientWidth,
          h: el.clientHeight,
          w: el.clientWidth,
        };
      }, scrollSelector)
    : null;

  if (!info || (info.maxTop < 2 && info.maxLeft < 2)) {
    add(await auditTapTargets(page, opts));
    return merged;
  }
  const positions: { top: number; left: number }[] = [];
  const stepsOf = (max: number, view: number) => {
    const out = [0];
    // 60px ずつ重ねて動かす（高さ 60px までのボタンは、どこかの位置で必ず全体が見える）
    const step = Math.max(40, view - 60);
    for (let v = step; v < max; v += step) out.push(v);
    if (max >= 2) out.push(max);
    return out;
  };
  if (info.maxLeft >= 2) for (const left of stepsOf(info.maxLeft, info.w)) positions.push({ top: 0, left });
  else for (const top of stepsOf(info.maxTop, info.h)) positions.push({ top, left: 0 });
  // 長い譜面は先頭から maxPositions か所まで（同じ形の小節が続くだけなので、時間をかけない）
  positions.splice(opts.maxPositions ?? 6);

  for (const pos of positions) {
    await page.evaluate(
      ([sel, top, left]) => {
        const el = [...document.querySelectorAll<HTMLElement>(sel as string)].pop()!;
        el.scrollTop = top as number;
        el.scrollLeft = left as number;
        return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      [scrollSelector, pos.top, pos.left] as const,
    );
    add(await auditTapTargets(page, opts));
  }
  await page.evaluate(
    ([sel, top, left]) => {
      const el = [...document.querySelectorAll<HTMLElement>(sel as string)].pop()!;
      el.scrollTop = top as number;
      el.scrollLeft = left as number;
    },
    [scrollSelector, info.top, info.left] as const,
  );
  return merged;
}
