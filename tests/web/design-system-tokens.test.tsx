// @vitest-environment node
// 디자인 시스템 토큰(packages/design-system/src/tokens.css)을 웹 앱과 같은 방식으로 Tailwind에 넣어 본다.
import { compile } from '@tailwindcss/node';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const webSrc = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/web/src');

async function build(candidates: string[]) {
  const css = readFileSync(resolve(webSrc, 'styles.css'), 'utf8');
  const compiler = await compile(css, { base: webSrc, onDependency: () => {} });
  return compiler.build(candidates);
}

describe('design-system 토큰', () => {
  it('브랜드 색은 branding 결정(D-095 1)의 블랙과 아이보리다', async () => {
    const out = await build(['bg-black', 'bg-ivory']);
    expect(out).toMatch(/--color-black:\s*#1a1a1a/i);
    expect(out).toMatch(/--color-ivory:\s*#fbf7ec/i);
  });

  it('branding에 없는 Tailwind 기본 색은 만들지 않는다', async () => {
    const out = await build(['bg-red-600', 'text-gray-500', 'bg-white']);
    expect(out).not.toContain('.bg-red-600');
    expect(out).not.toContain('.text-gray-500');
    expect(out).not.toContain('.bg-white');
  });

  it('밝은 모드는 아이보리 바탕, 다크 모드는 블랙 바탕이다 (D-095 2)', async () => {
    const out = await build(['bg-surface', 'text-ink']);
    expect(out).toMatch(/\.bg-surface\s*\{\s*background-color:\s*var\(--ds-surface\)/);
    expect(out).toMatch(/\.text-ink\s*\{\s*color:\s*var\(--ds-ink\)/);
    expect(out).toMatch(/\[data-theme="light"\]\s*\{\s*--ds-surface:\s*var\(--color-ivory\);\s*--ds-ink:\s*var\(--color-black\)/);
    expect(out).toMatch(/\[data-theme="dark"\]\s*\{\s*--ds-surface:\s*var\(--color-black\);\s*--ds-ink:\s*var\(--color-ivory\)/);
  });

  it('dark: 변형은 data-theme="dark" 아래에서 켜진다', async () => {
    const out = await build(['dark:bg-black']);
    expect(out).toContain('[data-theme=dark]');
  });

  it('간격 단계는 Tailwind 기본을 그대로 쓴다 (임시)', async () => {
    const out = await build(['p-4', 'rounded-lg', 'text-lg']);
    expect(out).toMatch(/--spacing:\s*0\.25rem/);
    expect(out).toContain('.p-4');
    expect(out).toContain('.rounded-lg');
  });
});
