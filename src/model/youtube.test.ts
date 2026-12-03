import { describe, expect, it } from 'vitest';
import { parseYouTubeUrl } from './youtube';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeUrl', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?v=${ID}`],
    [`http://www.youtube.com/watch?v=${ID}`],
    [`https://www.youtube.com/watch?v=${ID}&t=30s`],
    [`https://www.youtube.com/watch?v=${ID}&list=PL123&index=2`],
    [`https://www.youtube.com/watch?feature=share&v=${ID}`],
    [`https://www.youtube.com/watch?v=${ID}#t=1m`],
    [`https://youtu.be/${ID}`],
    [`https://youtu.be/${ID}?si=AbCdEfGhIjK`],
    [`https://youtu.be/${ID}?t=30`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://youtube.com/shorts/${ID}?feature=share`],
    [`https://www.youtube.com/embed/${ID}`],
    [`https://www.youtube.com/embed/${ID}?start=10`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`https://www.youtube.com/live/${ID}?si=xyz`],
    [`https://www.youtube.com/v/${ID}`],
    [`https://music.youtube.com/watch?v=${ID}&list=RDAMVM`],
    [`https://m.youtube.com/watch?v=${ID}`],
    [`https://m.youtube.com/watch?v=${ID}&feature=youtu.be`],
    [`https://m.youtube.com/shorts/${ID}`],
  ])('extracts the id from %s', (url) => {
    expect(parseYouTubeUrl(url)).toBe(ID);
  });

  it.each([
    [`youtube.com/watch?v=${ID}`],
    [`www.youtube.com/watch?v=${ID}`],
    [`youtu.be/${ID}`],
    [`m.youtube.com/watch?v=${ID}`],
  ])('accepts URLs without a scheme: %s', (url) => {
    expect(parseYouTubeUrl(url)).toBe(ID);
  });

  it('accepts a bare 11-character id (with surrounding whitespace)', () => {
    expect(parseYouTubeUrl(ID)).toBe(ID);
    expect(parseYouTubeUrl(`  ${ID}\n`)).toBe(ID);
    expect(parseYouTubeUrl('abc_DEF-123')).toBe('abc_DEF-123');
  });

  it('trims URLs and ignores host case', () => {
    expect(parseYouTubeUrl(`  https://WWW.YouTube.com/watch?v=${ID}  `)).toBe(ID);
  });

  it.each([
    [''],
    ['   '],
    ['hello'],
    ['not a url at all'],
    [`${ID}X`], // 12 chars
    ['dQw4w9WgXc'], // 10 chars
    ['dQw4w9WgX!Q'], // invalid character
    ['https://www.youtube.com/watch?v=short'],
    ['https://www.youtube.com/watch'],
    [`https://www.youtube.com/watch?vid=${ID}`],
    ['https://www.youtube.com/'],
    ['https://www.youtube.com/channel/UCuAXFkgsw1L7xaCfnd5JJOw'],
    ['https://www.youtube.com/@someone'],
    ['https://www.youtube.com/playlist?list=PL1234567890'],
    ['https://youtu.be/'],
    ['https://vimeo.com/123456789'],
    [`https://evil.com/watch?v=${ID}`],
    [`https://notyoutube.com/watch?v=${ID}`],
    [`https://youtube.com.evil.com/watch?v=${ID}`],
    [`https://evil.com/embed/${ID}`],
    ['javascript:alert(1)'],
  ])('returns null for %j', (input) => {
    expect(parseYouTubeUrl(input)).toBeNull();
  });
});
