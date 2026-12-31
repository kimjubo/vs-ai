# VS.AI

인공지능의 반란이 시작됐다. 지금 출격해 저지하라.

3D 종스크롤 슈팅. 6스테이지, 보스 6종, 난이도 3단계. 이 저장소 루트의 `index.html`이 브라우저에서 바로 도는 게임입니다.

**플레이:** https://kimjubo.github.io/vs-ai/
**2D 원작:** https://kimjubo.github.io/vs-ai/classic/

| | 키보드 | 터치 |
|---|---|---|
| 이동 | WASD · 방향키 | 드래그 |
| 사격 | 자동 | 자동 |
| 정밀 | Shift | 두 번째 손가락 |
| 해킹 | E | 해킹 버튼 |
| 폭탄 | Space | 폭탄 버튼 |

적탄을 스치면 게이지가 찹니다. 다 차면 해킹. 주변 적탄이 내 유도탄이 됩니다.

## 빌드

```bash
npm install
```

```bash
npm run build:pages
```

`docs/`에 빌드하고 저장소 루트로 복사합니다. 기획 노트는 [DESIGN.md](DESIGN.md).
