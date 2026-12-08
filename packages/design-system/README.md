# packages/design-system

원장·강사·학생·학부모 화면이 함께 쓰는 디자인 시스템(중앙 레포 D-064, D-100 5). 스타일은 Tailwind CSS v4다.

## 지금 있는 것

- `src/tokens.css`: 색·글꼴 토큰과 다크/밝은 모드.
  - 색은 branding 결정(D-095)의 블랙 `#1A1A1A`, 아이보리 `#FBF7EC` 둘뿐이다. Tailwind 기본 색은 지웠다.
  - 화면은 `bg-surface`, `text-ink`를 쓴다. 감싼 요소의 `data-theme="light"`(아이보리 바탕) 또는
    `data-theme="dark"`(블랙 바탕)에 따라 값이 바뀐다. 아무것도 없으면 밝은 모드다.
  - 간격·모서리·글자 크기는 Tailwind 기본 단계, 글꼴은 기기 기본 한글 글꼴이다. 둘 다 임시값이다.

## 아직 없는 것

- 기본 부품(버튼, 입력칸 등). 흐린 글자·테두리·비활성·오류 표시에 쓸 색을 branding이 정한 뒤 만든다.
  부품의 뼈대는 Base UI(`@base-ui/react`)로 정했다.

## 쓰는 법

```css
/* apps/web/src/styles.css */
@import "tailwindcss";
@import "@academy/design-system/tokens.css";
```

부품이 생기면 화면은 부품만 쓰고, 모양을 정하는 클래스는 부품 안에만 둔다.
