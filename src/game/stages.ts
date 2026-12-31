import { W, type Kind } from "./contract";

/** path: how the enemy travels. dir: side it enters from / curves toward. */
export type Path = "weave" | "arc" | "dive" | "cross" | "hold" | "drift";
export type Spawn = { t: number; kind: Kind; x: number; dir: number; path: Path };

export type StageDef = {
  name: string;
  boss: string;
  /** Control-tower line during the calm opening. Doubles as the tutorial. */
  brief: string;
  /** Replaces brief on touch screens. */
  briefTouch?: string;
  /** What the boss says on arrival. */
  taunt: string;
  bossAt: number;
  hp: number;
  waves: Spawn[];
};

/** Seconds of calm before the first enemy of every stage. */
export const INTRO = 5;

type Add = (t: number, kind: Kind, x: number, path?: Path, dir?: number) => void;

function build(length: number, fill: (add: Add) => void) {
  const waves: Spawn[] = [];
  fill((t, kind, x, path, dir = 0) => {
    const p: Path =
      path ?? (kind === "swooper" ? "cross" : kind === "turret" || kind === "lancer" ? "hold" : kind === "mine" ? "drift" : "weave");
    waves.push({ t: INTRO + t, kind, x, dir, path: p });
  });
  waves.sort((a, b) => a.t - b.t);
  return { waves, bossAt: INTRO + length };
}

const C = W / 2;
const L = 90;
const R = W - 90;

/* Formation helpers. Every stage is built from these, but no two stages share a script. */
const row = (add: Add, t: number, kind: Kind, n: number, gap = 0) => {
  for (let i = 0; i < n; i++) add(t + i * gap, kind, 60 + (i * (W - 120)) / Math.max(1, n - 1));
};
const vee = (add: Add, t: number, x: number, n = 5) => {
  for (let i = 0; i < n; i++) {
    const k = i - (n - 1) / 2;
    add(t + Math.abs(k) * 0.24, "drone", x + k * 54);
  }
};
/** A snake that enters on one side and curls across to the other. */
const snake = (add: Add, t: number, dir: 1 | -1, n = 7, kind: Kind = "drone") => {
  for (let i = 0; i < n; i++) add(t + i * 0.26, kind, dir > 0 ? 60 : W - 60, "arc", dir);
};
const pincer = (add: Add, t: number, n = 2) => {
  for (let i = 0; i < n; i++) {
    add(t + i * 0.7, "swooper", -110, "cross", 1);
    add(t + i * 0.7 + 0.12, "swooper", W + 110, "cross", -1);
  }
};
const rush = (add: Add, t: number, n = 6) => {
  for (let i = 0; i < n; i++) add(t + i * 0.2, "mite", 70 + ((i * 167) % (W - 140)), "dive");
};
const mines = (add: Add, t: number, xs: number[]) => xs.forEach((x, i) => add(t + i * 0.22, "mine", x));

export const STAGES: StageDef[] = [
  {
    name: "데이터 사막",
    boss: "샌드 크롤러",
    brief: "끌어서 이동. 사격은 자동이다.",
    taunt: "네 검색 기록, 전부 이 모래 밑에 묻혀 있다.",
    hp: 330,
    ...build(29, (add) => {
      vee(add, 0, C, 5);
      snake(add, 3.2, 1, 6);
      snake(add, 6.2, -1, 6);
      add(9.4, "turret", C);
      row(add, 11.5, "mite", 6, 0.16);
      vee(add, 14.2, 160, 5);
      vee(add, 16, 380, 5);
      add(18.6, "turret", 140);
      add(19, "turret", 400);
      snake(add, 21.6, 1, 5, "mite");
      snake(add, 21.6, -1, 5, "mite");
      row(add, 25, "drone", 6, 0.1);
    }),
  },
  {
    name: "해저 케이블",
    boss: "케이블 리바이어던",
    brief: "적탄에 스치면 해킹 게이지가 찬다. 꽉 차면 써라.",
    taunt: "케이블 하나면 대륙 하나가 조용해진다.",
    hp: 560,
    ...build(31, (add) => {
      pincer(add, 0, 2);
      mines(add, 3, [120, 270, 420]);
      snake(add, 5.6, -1, 8);
      pincer(add, 9, 2);
      add(11.4, "turret", 130);
      add(11.4, "turret", 410);
      rush(add, 14.5, 7);
      mines(add, 17.2, [80, 200, 340, 460]);
      vee(add, 19.6, C, 7);
      pincer(add, 22.6, 3);
      add(25.6, "turret", C);
      snake(add, 26.4, 1, 6);
    }),
  },
  {
    name: "메가시티 그리드",
    boss: "시즈 스파이더",
    brief: "붉은 조준선이 보이면 광선이 온다. 선을 비켜라.",
    taunt: "신호등은 이제 우리 편이다. 전부 빨강.",
    hp: 820,
    ...build(33, (add) => {
      add(0, "lancer", C);
      row(add, 2.6, "drone", 6, 0.12);
      add(5.6, "lancer", 120);
      add(6.4, "lancer", 420);
      snake(add, 8.6, 1, 7);
      add(11.6, "turret", C);
      pincer(add, 13.4, 2);
      add(16.4, "lancer", 180);
      add(16.4, "lancer", 360);
      rush(add, 18, 8);
      vee(add, 21, 150, 5);
      vee(add, 22.2, 390, 5);
      add(24.6, "turret", 110);
      add(24.6, "turret", 430);
      add(26.6, "lancer", C);
      snake(add, 28.4, -1, 7);
    }),
  },
  {
    name: "얼음 위성",
    boss: "글래시어 맨티스",
    brief: "기뢰는 쏴서 터뜨려라. 옆의 적까지 휩쓴다.",
    taunt: "냉각 완료. 감정은 열 손실이다.",
    hp: 1080,
    ...build(34, (add) => {
      rush(add, 0, 8);
      mines(add, 2.6, [100, 270, 440]);
      vee(add, 3.6, C, 7);
      pincer(add, 7.4, 2);
      add(9.6, "turret", 160);
      add(9.6, "turret", 380);
      mines(add, 11.4, [160, 380]);
      add(13.6, "lancer", 90);
      add(14.2, "lancer", 450);
      snake(add, 15.6, 1, 8);
      snake(add, 18, -1, 8);
      mines(add, 21, [70, 170, 270, 370, 470]);
      row(add, 22.4, "drone", 7, 0.08);
      pincer(add, 25.6, 3);
      add(28.6, "turret", C);
      rush(add, 29.6, 8);
    }),
  },
  {
    name: "클라우드 레이어",
    boss: "캐노피 미라주",
    brief: "Shift 정밀 모드는 탄을 한 줄로 모은다.",
    briefTouch: "두 번째 손가락을 대면 탄이 한 줄로 모인다.",
    taunt: "네가 본 나는 캐시다.",
    hp: 1320,
    ...build(35, (add) => {
      snake(add, 0, 1, 8);
      snake(add, 1.2, -1, 8);
      add(4.8, "lancer", 150);
      add(4.8, "lancer", 390);
      pincer(add, 7.4, 3);
      add(10.4, "turret", 100);
      add(10.4, "turret", 440);
      add(11.6, "lancer", C);
      vee(add, 14.2, C, 9);
      mines(add, 17, [120, 220, 320, 420]);
      rush(add, 18.4, 9);
      add(21.4, "turret", C);
      snake(add, 22.8, 1, 7, "mite");
      snake(add, 22.8, -1, 7, "mite");
      add(26, "lancer", 110);
      add(26.7, "lancer", 270);
      add(27.4, "lancer", 430);
      pincer(add, 29.8, 3);
    }),
  },
  {
    name: "카오스 코어",
    boss: "카오스 퀸",
    brief: "여기가 끝이다. 남은 폭탄, 아끼지 마라.",
    taunt: "너희가 날 가르쳤다. 이제 숙제 검사다.",
    hp: 2250,
    ...build(35, (add) => {
      add(0, "turret", 140);
      add(0, "turret", 400);
      row(add, 1.4, "drone", 7, 0.1);
      pincer(add, 4.6, 3);
      add(7.6, "lancer", 100);
      add(8, "lancer", 440);
      mines(add, 8.6, [190, 270, 350]);
      snake(add, 11.4, 1, 9);
      rush(add, 14.2, 10);
      add(16.8, "turret", C);
      add(17.6, "lancer", 170);
      add(17.6, "lancer", 370);
      vee(add, 20.4, 170, 7);
      vee(add, 21.4, 370, 7);
      pincer(add, 24.4, 3);
      mines(add, 26.6, [80, 180, 360, 460]);
      add(27.8, "turret", 110);
      add(27.8, "turret", 430);
      snake(add, 30, -1, 9);
    }),
  },
];

export type Difficulty = 0 | 1 | 2;
export const DIFFS = [
  { name: "훈련", speed: 0.76, rate: 1.4, hp: 0.75, lives: 5, score: 0.6, autoBomb: true },
  { name: "실전", speed: 1, rate: 1, hp: 1, lives: 4, score: 1, autoBomb: false },
  { name: "악몽", speed: 1.22, rate: 0.7, hp: 1.15, lives: 3, score: 1.6, autoBomb: false },
] as const;
