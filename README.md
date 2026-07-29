# Sitegeist

브라우저 환경을 순차적으로 바꾸며 baseline과 다른 웹 동작을 찾고, 발견한
반례에서 불필요한 조건을 제거해 최소 trigger를 복원하는 로컬 vertical
slice입니다.

## 실행

```bash
pnpm install
pnpm exec playwright install chromium
pnpm dev
```

브라우저에서 `http://127.0.0.1:4173`을 열면 내장 fixture URL이 자동으로
입력됩니다.

UI 없이 같은 전체 조사를 실행하려면:

```bash
pnpm demo
```

## 검증

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

개발 서버가 실행 중일 때 브라우저 UI 전체 흐름도 검증할 수 있습니다.

```bash
pnpm smoke:ui
```

관측 스크린샷은 `var/artifacts/`에 저장됩니다. 상태는 프로세스 메모리에만
보관되므로 서버를 재시작하면 조사 기록이 초기화됩니다.
