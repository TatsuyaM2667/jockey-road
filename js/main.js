// ==================================================================================
// main.js — 画面の切り替え・操作・HUD・実況
// ==================================================================================
// 画面 (index.html の data-screen) は 1 つだけ表示し、3D の舞台 (GameRace) はずっと後ろで動かす。
// タイトルなどでは AI だけのレースを流し (デモ)、出走するとプレイヤーの馬を入れて作り直す。
import { GameRace, STEP } from "./race3d.js";
import * as Online from "./online.js";
import { seg } from "./board.js";
import * as Net from "./net.js";
import { Sound } from "./audio.js";
import * as C from "./career.js";
import {
  standings,
  remaining,
  inFinalStraight,
  results,
  margin,
  WHIPS,
  seeded,
  step,
  SKILLS,
} from "./physics.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const yen = (man) =>
  man >= 10000
    ? `${Math.floor(man / 10000)}億${man % 10000 ? `${(man % 10000).toLocaleString()}万` : ""}円`
    : `${man.toLocaleString()}万円`;
const fmtTime = (t) =>
  `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const STYLE_NOTE = [
  "スタートから先頭へ。スピード自慢",
  "好位につけて押し切る。安定感",
  "中団でためて直線で伸びる",
  "最後方から一気。瞬発力が武器",
];
/** 項目と値の組を、出馬表のような <dl> に並べる (値が空の組は出さない) */
const facts = (pairs) =>
  `<dl class="facts">${pairs.filter((p) => p && p[1] !== "" && p[1] != null).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
const gradeClass = (name) =>
  ({ GI: "g1", GII: "g2", GIII: "g3", オープン: "op" })[name] ?? "";

const sound = new Sound();
let career = C.load();
let current = null; // { race, field, mode: "career" | "quick", night }
let camPref = "jockey";

const game = new GameRace($("#canvas"), {
  onFrame: onFrame,
  onEvents: onEvents,
});

// ---------------- 画面 ----------------
const screens = {};
function show(id) {
  $$("[data-screen]").forEach((s) => (s.hidden = s.id !== id));
  document.body.classList.toggle("racing", id === "race");
  document.body.classList.toggle("on-title", id === "title"); // 右上の設定はタイトルだけに出す
  if (id === "title") leaveRoom(); // タイトルへ戻ったら通信対戦の部屋から抜ける
  screens[id]?.();
  if (id !== "race" && id !== "replay" && !game.demo) demo();
}
document.addEventListener("pointerdown", () => sound.unlock(), {
  capture: true,
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (b) {
    sound.click();
    show(b.dataset.go);
  }
});

// --- タイトル ---
screens.title = () => {
  $("#btn-continue").hidden = !(career && !career.retired);
  // 主ボタンは 1 つだけ: 続きがあれば「続きから」を主に、「キャリアを始める」は控えめに
  $("#btn-new").classList.toggle("primary", $("#btn-continue").hidden);
};
$("#btn-continue").onclick = () => show("stable");
$("#btn-new").onclick = () => {
  if (
    career &&
    !career.retired &&
    !confirm(
      "いまのキャリアを終えて、新しく始めますか? (いまの馬は殿堂に入ります)",
    )
  )
    return;
  if (career && !career.retired) C.addHall(career, false);
  show("select");
};
$("#btn-quick").onclick = () => show("quick");
$("#btn-hall").onclick = () => show("hall");
let helpBack = "title";
$("#btn-help").onclick = () => {
  helpBack = "title";
  show("help");
};
$("#help-back").onclick = () => show(helpBack);

// --- 馬選び ---
const statBars = (st) =>
  Object.entries(C.STAT_NAMES)
    .map(
      ([k, n]) =>
        `<div class="stat"><span>${n}</span><div class="bar"><i style="width:${Math.min(100, (st[k] / 120) * 100)}%"></i></div><b>${Math.round(st[k])}</b></div>`,
    )
    .join("");
const swatch = (coat) =>
  `<span class="swatch" style="background:${C.coatOf(coat)[0]}"></span>`;
screens.select = () => {
  const list = C.candidates(Date.now());
  $("#cand").innerHTML = list
    .map(
      (h, i) => `<button class="card" data-i="${i}">
      <b>${esc(h.name)}</b><span class="tag">${C.STYLES[h.style]}</span>${swatch(h.coat)}<small>${esc(h.coat)}</small>
      <p>${STYLE_NOTE[h.style]}</p>${statBars(h.stats)}</button>`,
    )
    .join("");
  $$("#cand .card").forEach(
    (b) =>
      (b.onclick = () => {
        sound.click();
        career = C.newCareer(list[+b.dataset.i]);
        C.save(career);
        show("stable");
      }),
  );
};

// --- 厩舎 ---
screens.stable = () => {
  if (!career) return show("title");
  const h = career.horse;
  $("#st-name").innerHTML = `${swatch(h.coat)}${esc(h.name)}`;
  $("#st-name").title = h.coat;
  // 馬のことは 1 行の欄にまとめる (調子・スキルもここ)
  $("#st-sub").innerHTML = facts([
    ["脚質", C.STYLES[h.style]],
    ["調子", C.CONDITIONS[career.cond]],
    ["戦績", `${career.races}戦${career.wins}勝`],
    ["獲得賞金", yen(career.money)],
    ["スキル", (h.skills ?? []).length ? h.skills.map((k) => `<span title="${esc(SKILLS[k])}">${esc(k)}</span>`).join("、") : "なし"],
  ]);
  $("#st-stats").innerHTML = statBars(h.stats);
  // お知らせ (レースのあとのできごと) とスキルの選択
  const notes = career.notes ?? [];
  const offer = career.skillOffer;
  $("#st-notes").hidden = !notes.length && !offer;
  $("#st-notes").innerHTML =
    notes.map((n) => `<p>${esc(n)}</p>`).join("") +
    (offer
      ? `<div class="cards skill-pick">${offer
          .map(
            (k) =>
              `<button class="card" data-skill="${esc(k)}"><b>${esc(k)}</b><p>${esc(SKILLS[k])}</p></button>`,
          )
          .join("")}</div>`
      : "");
  $$("#st-notes [data-skill]").forEach(
    (b) =>
      (b.onclick = () => {
        sound.chime();
        C.learnSkill(career, b.dataset.skill);
        career.notes = [`スキル「${b.dataset.skill}」を覚えた`];
        C.save(career);
        screens.stable();
      }),
  );
  const r = career.rival;
  $("#st-rival").innerHTML = r ? `宿敵 <b>${esc(r.name)}</b> (${C.STYLES[r.style]})` : "";
  const race = C.nextRace(career);
  $("#st-next").innerHTML =
    `<div class="rc-name"><span class="grade ${gradeClass(race.className)}">${esc(race.className)}</span>${esc(race.name)}</div>
    ${facts([["コース", `${esc(race.course)} ${race.surface}${race.distance}m`], ["頭数", `${race.n}頭`], ["1着賞金", yen(race.prize)]])}
    ${race.trip ? `<div class="rc-meta trip">${career.home ?? "美浦"}からの遠征。${race.tripTired ? "輸送の疲れで調子が 1 段下がる" : "輸送は無事"}</div>` : ""}
    ${career.subNext ? `<div class="rc-meta trip">乗り替わり: このレースはほかの騎手が乗る</div>` : ""}
    ${career.cls === C.CLASSES.length - 1 ? `<div class="rc-meta">クラシック三冠 ${career.giIndex + 1} / 3 戦目</div>` : ""}`;
  $("#btn-train").disabled = career.trained;
  $("#btn-enter").textContent = career.subNext ? "レースの結果を聞く" : "出走する";
  $("#btn-train").textContent = career.trained ? "調教済み" : "調教する";
  $("#st-history").innerHTML = career.history.length
    ? `<tr><th>レース</th><th>条件</th><th class="num">着順</th><th class="num">賞金</th></tr>` +
      [...career.history]
        .reverse()
        .map(
          (x) =>
            `<tr><td>${esc(x.name)}${x.sub ? " (乗り替わり)" : ""}</td><td>${esc(x.course)} ${x.surface}${x.distance}m</td><td class="num">${x.place} / ${x.n}</td><td class="num">${x.prize ? yen(x.prize) : "-"}</td></tr>`,
        )
        .join("")
    : `<tr><td class="muted">まだレースに出ていません</td></tr>`;
};
$("#btn-train").onclick = () => show("training");
$("#btn-enter").onclick = () => {
  if (career.subNext) {
    const out = C.subRace(career);
    C.save(career);
    if (out.retired) return ending(out.triple);
    return screens.stable();
  }
  const race = C.nextRace(career);
  const field = C.buildField(
    race,
    { ...career.horse, cond: C.raceCond(career, race) },
    career.rival,
  );
  current = {
    race,
    field,
    mode: "career",
    night: race.cls < C.CLASSES.length - 1 && seeded(race.seed)() < 0.2,
  };
  show("paddock");
};
$("#btn-retire").onclick = () => {
  if (!confirm(`${career.horse.name} を引退させますか?`)) return;
  career.retired = true;
  ending(false);
};

// --- 調教 ---
screens.training = () => {
  $("#tr-result").textContent = "";
  $("#tr-cards").innerHTML = C.TRAININGS.map(
    (
      t,
    ) => `<button class="card" data-id="${t.id}" ${career.trained ? "disabled" : ""}>
      <b>${t.name}</b><p>${t.desc}</p>${t.stat ? `<span class="tag">${C.STAT_NAMES[t.stat]} ${Math.round(career.horse.stats[t.stat])}</span>` : `<span class="tag">調子 ${C.CONDITIONS[career.cond]}</span>`}</button>`,
  ).join("");
  $$("#tr-cards .card").forEach(
    (b) =>
      (b.onclick = () => {
        if (career.trained) return;
        sound.click();
        const r = C.train(career, b.dataset.id);
        C.save(career);
        const cond =
          r.condDelta > 0
            ? "調子が上がった"
            : r.condDelta < 0
              ? "少し疲れが出た (調子が下がった)"
              : "";
        $("#tr-result").textContent = [
          r.stat ? `${C.STAT_NAMES[r.stat]} +${r.gain}` : "",
          cond,
        ]
          .filter(Boolean)
          .join("。");
        $$("#tr-cards .card").forEach((x) => (x.disabled = true));
        setTimeout(() => show("stable"), 1500);
      }),
  );
};

// --- クイックレース ---
screens.quick = () => {
  if (!$("#q-course").options.length) {
    $("#q-course").innerHTML = C.COURSES.map(
      (c) =>
        `<option${c.name === "東京" ? " selected" : ""}>${c.name}</option>`,
    ).join("");
    $("#q-class").innerHTML = C.CLASSES.map(
      (c, i) =>
        `<option value="${i}"${i === 3 ? " selected" : ""}>${c.name} (相手の平均 ${c.ai})</option>`,
    ).join("");
  }
};
function quickRace(seed = Date.now() % 1e9) {
  const cls = +$("#q-class").value,
    base = C.CLASSES[cls];
  const course = $("#q-course").value,
    distance = +$("#q-dist").value,
    surface = $("#q-surface").value;
  const race = {
    name: `${course} ${surface}${distance}m`,
    course,
    distance,
    surface,
    cls,
    className: base.name,
    n: Math.min(base.n, 16),
    prize: base.prize,
    seed,
    ...C.weatherOf(seed),
  };
  // 自分の馬は相手と同じくらいの強さ (腕で勝つ)
  const me = C.candidates(seed)[seed % 3];
  me.stats = Object.fromEntries(
    Object.keys(me.stats).map((k) => [
      k,
      base.ai + 3 + (me.stats[k] - 46) * 0.5,
    ]),
  );
  const field = C.buildField(race, { ...me, cond: 2 }, null);
  current = { race, field, mode: "quick", night: $("#q-night").value === "1" };
  show("paddock");
}
$("#q-start").onclick = () => quickRace();

// --- パドック ---
const wakuBadge = (f) => {
  const bg = C.WAKU_COLORS[f.waku - 1];
  return `<span class="waku" style="background:${bg};color:${[1, 5].includes(f.waku) ? "#111" : "#fff"}">${f.waku}</span>`;
};
screens.paddock = () => {
  const { race, field } = current;
  const course = C.courseOf(race.course);
  $("#pd-kicker").textContent = `${race.course}競馬場 ${race.className}`;
  $("#pd-name").textContent = race.name;
  $("#pd-sub").innerHTML = facts([
    ["距離", `${race.surface}${race.distance}m`],
    ["頭数", `${race.n}頭`],
    ["回り", `${course.turn}回り`],
    ["最後の直線", `${Math.round(course.straight)}m`],
    ["天気", race.weather],
    ["馬場", race.going],
    current.night && ["時間帯", "ナイター"],
  ]);
  const rival = field.find((f) => f.isRival);
  $("#pd-rival").hidden = !rival;
  if (rival)
    $("#pd-rival").textContent =
      `宿敵 ${rival.name} の騎手「${C.RIVAL_LINES[race.seed % C.RIVAL_LINES.length]}」`;
  $("#pd-field").innerHTML =
    `<tr><th>枠</th><th class="num">馬番</th><th>馬名</th><th>脚質</th><th class="num">人気</th><th class="num">単勝</th></tr>` +
    field
      .map(
        (f) =>
          `<tr class="${f.isPlayer ? "me" : f.isRival ? "foe" : ""}"><td>${wakuBadge(f)}</td><td class="num">${f.num}</td><td>${esc(f.name)}${f.isPlayer ? " (あなた)" : ""}</td><td>${C.STYLES[f.style]}</td><td class="num">${f.pop}</td><td class="num">${f.odds.toFixed(1)}</td></tr>`,
      )
      .join("");
};
/** レースや出馬表から戻る画面 (遊び方ごと) */
const backScreen = () => ({ career: "stable", versus: "versus" })[current.mode] ?? "quick";
$("#pd-back").onclick = () => show(backScreen());
$("#pd-go").onclick = () => startRace();

// ---------------- レース ----------------
const keys = { push: false, hold: false };
let pushLock = false; // ゲートが開く前から押していたら、一度離すまで「押す」を受け付けない
let raceState = null;

function startRace() {
  const { race, field } = current;
  const course = C.courseOf(race.course);
  show("race");
  // 同じコース・馬場・距離の自己ベストがあれば、ゴーストとして一緒に走らせる
  const ghost = C.ghostFor(C.ghostKey(race));
  game.load(
    {
      course,
      distance: race.distance,
      surface: race.surface,
      weather: race.weather,
      going: race.going,
      seed: race.seed,
      night: current.night,
      field: field.map((f) => ({ ...f, cond: C.condFactor(f.cond) })),
    },
    { ghost },
  );
  current.ghostTime = ghost?.time ?? null;
  raceState = {
    phase: "intro",
    course,
    me: null,
    lastPos: 99,
    lastSay: {},
    finishedAt: 0,
    last: performance.now(),
    timers: [],
    charged: false,
    rivalAhead: null,
  };
  raceState.me = game.sim.runners.find((r) => r.isPlayer);
  // 右回りなら「内」ボタンを右側に (見た目の左右と合わせる)
  $(".pad-lr").style.flexDirection =
    course.turn === "右" ? "row-reverse" : "row";
  $("#h-of").textContent = `/ ${field.length}`;
  $("#h-cam").textContent = `カメラ: ${CAM_NAMES[camPref]}`;
  drawMapBase();
  keys.push = keys.hold = false;
  sound.unlock();
  const d = sound.fanfare(race.cls >= 6);
  sound.rain(race.weather === "雨" ? 1 : 0);
  const sky =
    race.weather === "雨"
      ? `雨の中、馬場は${race.going}`
      : race.going === "良"
        ? `天気は${race.weather}、良馬場`
        : `天気は${race.weather}、馬場は${race.going}`;
  say(`${race.name}、${sky}。まもなく発走です`, true);
  count("");
  const later = (ms, fn) => raceState.timers.push(setTimeout(fn, ms));
  later((d + 0.4) * 1000, () => {
    count("構えて");
    raceState.phase = "ready";
    // 合図のタイミングは毎回ばらばら (読めないように)
    later(800 + Math.random() * 1400, () => {
      pushLock = keys.push;
      syncMode();
      if (pushLock) toast("早すぎ! 一度離して押し直せ", "bad");
      game.start();
      game.setCamera(camPref);
      sound.gate();
      raceState.phase = "run";
      count("GO", true);
      later(700, () => count(""));
    });
  });
}
function endRace() {
  raceState?.timers.forEach(clearTimeout);
  window.speechSynthesis?.cancel();
  sound.crowd(0);
  sound.rain(0);
  raceState = null;
}
$("#h-quit").onclick = () => {
  if (!confirm("レースをやめますか? (キャリアでは成績に残りません)")) return;
  endRace();
  show(backScreen());
};
const CAM_NAMES = { jockey: "騎手", side: "中継", aerial: "上空" };
function cycleCam() {
  const order = Object.keys(CAM_NAMES);
  camPref = order[(order.indexOf(camPref) + 1) % order.length];
  if (raceState?.phase === "run") game.setCamera(camPref);
  $("#h-cam").textContent = `カメラ: ${CAM_NAMES[camPref]}`;
}
$("#h-cam").onclick = cycleCam;

// --- 操作 ---
function laneKey(dir) {
  // 画面の左右 → 内/外。左回りなら左が内、右回りなら右が内
  const inner = raceState?.course.turn === "右" ? 1 : -1;
  game.input.lane =
    dir === "left" ? (inner === -1 ? -1 : 1) : inner === -1 ? 1 : -1;
}
function syncMode() {
  if (!keys.push) pushLock = false;
  game.input.mode =
    keys.push && !pushLock ? "push" : keys.hold ? "hold" : "cruise";
  $$(".pb[data-k=push]").forEach((b) => b.classList.toggle("on", keys.push));
  $$(".pb[data-k=hold]").forEach((b) => b.classList.toggle("on", keys.hold));
}
const KEYMAP = {
  ArrowUp: "push",
  KeyW: "push",
  ArrowDown: "hold",
  KeyS: "hold",
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  Space: "whip",
};
addEventListener("keydown", (e) => {
  if (e.code === "KeyM") return toggleSfx();
  if (!raceState) return;
  const k = KEYMAP[e.code];
  if (e.code === "KeyC") return cycleCam();
  if (!k) return;
  e.preventDefault();
  press(k, true, e.repeat);
});
addEventListener("keyup", (e) => {
  const k = KEYMAP[e.code];
  if (k && raceState) press(k, false);
});
function press(k, down, repeat = false) {
  if (k === "push" || k === "hold") {
    keys[k] = down;
    syncMode();
    return;
  }
  if (!down || repeat || raceState?.phase !== "run") return;
  if (k === "whip") game.input.whip = true;
  else laneKey(k);
}
$$(".pb").forEach((b) => {
  const k = b.dataset.k;
  b.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    b.setPointerCapture?.(e.pointerId);
    press(k, true);
  });
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"])
    b.addEventListener(ev, () => press(k, false));
  b.addEventListener("contextmenu", (e) => e.preventDefault());
});
// スマホでは大事な場面で短く震わせる (対応していない端末では何もしない)
const touch = matchMedia("(pointer: coarse)").matches;
const buzz = (ms) => {
  if (touch) navigator.vibrate?.(ms);
};
addEventListener("blur", () => {
  keys.push = keys.hold = false;
  syncMode();
});

// --- HUD ---
function count(text, go = false) {
  const el = $("#h-count");
  el.textContent = text;
  el.className = `countdown${go ? " go" : ""}`;
}
let toastTimer = 0;
function toast(text, kind = "") {
  const el = $("#h-toast");
  el.textContent = text;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), 1400);
}
function say(text, force = false) {
  const el = $("#h-ticker");
  el.textContent = text;
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
  sound.speak(text, force);
}
/** 同じ種類の実況を gap 秒以内に繰り返さない */
function sayOnce(kind, gap, text, force) {
  const now = performance.now() / 1000,
    last = raceState.lastSay[kind] ?? -99;
  if (now - last < gap) return;
  raceState.lastSay[kind] = now;
  say(text, force);
}

function onFrame(sim) {
  if (replaying) {
    // リプレイは全頭がゴールして少ししたら結果に戻る
    if (sim.done && !replayTimer) replayTimer = setTimeout(stopReplay, 2500);
    return;
  }
  if (game.demo) {
    if (sim.done && !demoTimer)
      demoTimer = setTimeout(() => {
        demoTimer = 0;
        if (game.demo) demo();
      }, 1200);
    return;
  }
  if (!raceState) return;
  const now = performance.now(),
    dt = (now - raceState.last) / 1000;
  raceState.last = now;
  const me = raceState.me;
  const order = standings(sim);
  const pos = order.indexOf(me) + 1;
  const rem = Math.max(0, remaining(sim, me));
  // 順位はランプの数字。変わったときだけ描き直す
  if (raceState.shownPos !== pos) {
    raceState.shownPos = pos;
    $("#h-pos").innerHTML = seg(pos, `${pos}番手`);
  }
  $("#h-sta").style.width = `${(me.stamina / me.staminaMax) * 100}%`;
  $("#h-charge").style.width = `${me.charge * 100}%`;
  $(".meter.charge").classList.toggle("full", me.charge > 0.95);
  $("#h-remain").textContent = `${Math.ceil(rem)}m`;
  $("#h-whips").innerHTML = Array.from(
    { length: WHIPS },
    (_, i) => `<i class="${i < me.whips ? "" : "used"}"></i>`,
  ).join("");
  const spurt = me.mode === "push" && rem < 700;
  const m = $("#h-mode");
  m.textContent = me.finished
    ? "ゴール"
    : me.tired
      ? "バテた!"
      : me.duel != null
        ? "追い比べ!"
        : spurt
          ? "スパート!"
          : { push: "押す", hold: "抑える", cruise: "巡航" }[me.mode] +
            (me.drafting ? " (風よけ)" : "");
  m.className = `mode ${me.tired ? "tired" : me.mode}`;
  $(".pb.whip").classList.toggle(
    "ready",
    inFinalStraight(sim, me) && me.whips > 0 && !me.finished,
  );

  // 歓声と蹄の音
  const lead = order[0],
    leadRem = remaining(sim, lead),
    fin = sim.track.straightOnly ? 400 : sim.track.finish;
  sound.crowd(
    sim.t === 0
      ? 0.05
      : leadRem < fin
        ? 0.35 + (1 - Math.max(0, leadRem) / fin) * 0.65
        : 0.12,
  );
  sound.hooves(me.v * game.timeScale, dt);

  // 直線で順位を上げたら実況
  if (
    raceState.phase === "run" &&
    !me.finished &&
    rem < 700 &&
    pos < raceState.lastPos &&
    raceState.lastPos < 99
  ) {
    sayOnce(
      "up",
      2.2,
      pos === 1
        ? `${me.name}、ついに先頭に立った!`
        : `${me.name}、${pos}番手に上がった!`,
      pos === 1,
    );
  }
  raceState.lastPos = pos;
  // 脚がたまりきったら知らせる (仕掛けどき)
  if (me.charge > 0.95 && !raceState.charged && !me.finished) {
    raceState.charged = true;
    toast("脚がたまった!", "good");
    sound.chime();
  }
  // 宿敵が直線で自分を抜いた・抜き返した
  const rival = sim.runners.find((r) => r.isRival);
  if (rival && raceState.phase === "run" && !me.finished && rem < 600) {
    const ahead = order.indexOf(rival) < order.indexOf(me);
    if (raceState.rivalAhead === false && ahead)
      sayOnce("rival", 3, `宿敵 ${rival.name} が、${me.name}をとらえた!`, true);
    if (raceState.rivalAhead === true && !ahead)
      sayOnce("rival", 3, `${me.name}、宿敵 ${rival.name} を抜き返した!`, true);
    raceState.rivalAhead = ahead;
  }
  drawMap(sim);

  // 通信対戦: 自分の位置を 1 秒に 10 回、ゴールしたらタイムを部屋へ送る
  if (current.mode === "versus" && vs) {
    if (raceState.phase === "run" && now - (raceState.sentAt ?? 0) > 100) {
      raceState.sentAt = now;
      vs.net.send({ t: "pos", d: me.d, lane: me.lane, v: me.v });
    }
    if (me.finished && !raceState.sentFinish) {
      raceState.sentFinish = true;
      vs.times.set(vs.me, me.finishT);
      vs.net.send({ t: "finish", time: me.finishT });
    }
  }

  if (me.finished && !raceState.finishedAt) {
    raceState.finishedAt = now;
    raceState.timers.push(setTimeout(showResult, 3200));
  }
}

function onEvents(events) {
  if (game.demo || !raceState) return;
  const sim = game.sim,
    me = raceState.me;
  const name = (i) => sim.runners[i]?.name ?? "";
  for (const e of events) {
    const mine = e.index === me.index;
    switch (e.type) {
      case "goodStart":
        toast("好スタート!", "good");
        say(`${me.name}、好スタート!`, true);
        break;
      case "lateStart":
        toast("出遅れ…", "bad");
        say(`${me.name}、出遅れた! 後ろからの競馬になります`, true);
        break;
      case "start":
        say("スタートしました!", true);
        break;
      case "leader":
        if (sim.t > 6) sayOnce("leader", 9, `先頭は ${name(e.index)}`);
        break;
      case "finalCorner":
        say("第4コーナーをカーブして、まもなく直線!", true);
        break;
      case "straight": {
        const o = standings(sim);
        say(`最後の直線! 先頭は ${o[0].name}、${o[1].name}も来ている!`, true);
        break;
      }
      case "remain200": {
        const pos = standings(sim).indexOf(me) + 1;
        say(
          pos === 1
            ? `残り200! ${me.name}先頭、このまま押し切るか!`
            : `残り200! ${me.name}は${pos}番手!`,
          true,
        );
        break;
      }
      case "whip":
        if (mine) {
          sound.whip();
          game.shake = 1;
          game.kick = 1;
          buzz(25);
        }
        break;
      case "duel": {
        const o = sim.runners[e.other];
        sayOnce(
          "duel",
          5,
          o.isRival
            ? `宿敵 ${o.name} と馬体を併せた! 意地と意地のぶつかり合い!`
            : `${me.name}と${o.name}、並んで叩き合い!`,
          true,
        );
        buzz([30, 40, 30]);
        break;
      }
      case "noWhip":
        if (mine)
          toast(
            inFinalStraight(sim, me)
              ? "ムチはもう使えない"
              : "ムチは最後の直線で",
            "bad",
          );
        break;
      case "sideBlocked":
        if (mine) toast("横に馬がいる!", "bad");
        break;
      case "blocked":
        if (mine) {
          toast("前が壁! 外へ出せ!", "bad");
          sayOnce("blocked", 4, "前が壁!");
          buzz(60);
        }
        break;
      case "tired":
        if (mine) {
          toast("脚が上がった…", "bad");
          say(`${me.name}、苦しくなった!`, true);
        }
        break;
      case "finish":
        if (e.place === 1) {
          // 2 着がクビ差 (1m) 以内に迫っていて、自分が絡んでいたら写真判定の実況にする
          const second = standings(sim)[1];
          const photo =
            second && sim.D - second.d < 1 && (mine || second.isPlayer);
          say(
            photo
              ? `際どい! 2頭並んでゴール! 写真判定は…${name(e.index)}!`
              : mine
                ? `${me.name}、1着でゴールイン! やりました!`
                : `${name(e.index)}、1着でゴールイン!`,
            true,
          );
          if (mine) {
            sound.win();
            game.celebrate(current.race.cls >= 6); // 3D の紙吹雪・花火・スタンドのフラッシュ
          }
        }
        break;
    }
  }
}

// --- コース図 (右上) ---
let mapBase = null;
function drawMapBase() {
  const tr = game.track,
    cv = $("#h-map");
  const span = tr.straightOnly ? tr.S : tr.L,
    pts = [];
  for (let s = 0; s <= span; s += span / 160) pts.push(tr.at(s, 6));
  const xs = pts.map((p) => p.x),
    zs = pts.map((p) => p.z);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs) - 10,
    maxZ = Math.max(...zs) + 10;
  const pad = 12,
    sc = Math.min(
      (cv.width - pad * 2) / (maxX - minX || 1),
      (cv.height - pad * 2) / (maxZ - minZ || 1),
    );
  const map = (p) => [
    pad + (p.x - minX) * sc + (cv.width - pad * 2 - (maxX - minX) * sc) / 2,
    pad + (p.z - minZ) * sc + (cv.height - pad * 2 - (maxZ - minZ) * sc) / 2,
  ];
  mapBase = { pts: pts.map(map), map };
}
function drawMap(sim) {
  const cv = $("#h-map"),
    g = cv.getContext("2d");
  g.clearRect(0, 0, cv.width, cv.height);
  if (!mapBase) return;
  g.strokeStyle = "rgba(255,255,255,.35)";
  g.lineWidth = 6;
  g.lineJoin = "round";
  g.beginPath();
  mapBase.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  const [fx, fy] = mapBase.map(sim.track.at(sim.track.finish, 6));
  g.fillStyle = "#fff";
  g.fillRect(fx - 1.5, fy - 7, 3, 14);
  for (const r of [...sim.runners].sort(
    (a, b) => (a.isPlayer ? 1 : 0) - (b.isPlayer ? 1 : 0),
  )) {
    const [x, y] = mapBase.map(
      sim.track.at(sim.startS + Math.min(r.d, sim.D + 30), 6),
    );
    g.beginPath();
    g.fillStyle = r.isPlayer
      ? "#f5c542"
      : r.isRival
        ? "#ff6b6f"
        : "rgba(255,255,255,.75)";
    g.arc(x, y, r.isPlayer ? 5.5 : 3, 0, Math.PI * 2);
    g.fill();
  }
}

// ---------------- 結果 ----------------
function showResult() {
  if (!raceState) return;
  const sim = game.sim;
  // 後ろの馬がまだ走っていたら、計算だけ最後まで進める (リプレイと同じ刻みで)
  let guard = 0;
  while (!sim.done && guard++ < 120 * 120) step(sim, STEP, {});
  sim.events.length = 0;
  const { race, field } = current;
  const res = results(sim);
  const place = res.findIndex((r) => r.isPlayer) + 1;
  const me = res[place - 1],
    mine = field[me.index];
  endRace();
  // リプレイ用に記録を取っておき、自己ベストならゴーストとして保存する
  current.recording = game.recording();
  const best = C.saveGhost(C.ghostKey(race), { ...current.recording, time: me.time });
  const ghostNote =
    current.ghostTime == null
      ? "このコースの記録をゴーストに保存した"
      : best
        ? `自己ベスト更新! ゴーストに ${(current.ghostTime - me.time).toFixed(2)}秒 勝った`
        : `ゴースト (自己ベスト ${fmtTime(current.ghostTime)}) に ${(me.time - current.ghostTime).toFixed(2)}秒 届かず`;
  $("#rs-kicker").textContent = race.name;
  const pl = $("#rs-place");
  pl.innerHTML = `${seg(place, `${place}着`)}<small>着 / ${res.length}頭</small>`;
  pl.className = `place${place === 1 ? " win" : ""}`;
  const behind = res.slice(1, place).reduce((a, r) => a + r.gap, 0);
  $("#rs-line").innerHTML =
    place === 1
      ? facts([["勝ちタイム", fmtTime(res[0].time)], ["2着", esc(res[1].name)], ["着差", margin(res[1].gap)]])
      : facts([["勝ち馬", esc(res[0].name)], ["勝ちタイム", fmtTime(res[0].time)], ["勝ち馬との差", margin(behind)]]);

  const notes = [];
  let next = backScreen() === "stable" ? "training" : backScreen();
  if (current.mode === "career") {
    const out = C.finishRace(career, race, place, res.length, {
      pop: mine.pop,
    });
    C.save(career);
    if (out.prize) notes.push(`賞金 ${yen(out.prize)}`);
    if (out.promoted) notes.push(`昇級! 次は ${C.CLASSES[career.cls].name}`);
    if (out.triple) notes.push("三冠達成!");
    if (out.retired) next = "ending";
    else if (career.trained) next = "stable"; // ケガで調教できないときは厩舎へ
    raceState = null;
    current.outcome = out;
  }
  notes.push(ghostNote);
  if (place === 1 && mine.pop >= 5)
    notes.push(`大番狂わせ! ${mine.pop}番人気で勝利`);
  const rival = res.find((r) => field[r.index].isRival);
  if (rival)
    notes.push(
      res.indexOf(rival) + 1 < place
        ? `宿敵 ${rival.name} は ${res.indexOf(rival) + 1}着。次こそ`
        : `宿敵 ${rival.name} (${res.indexOf(rival) + 1}着) に先着`,
    );
  $("#rs-banner").hidden = !notes.length;
  $("#rs-banner").innerHTML = `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
  let acc = 0;
  $("#rs-table").innerHTML =
    `<tr><th class="num">着</th><th class="num">馬番</th><th>馬名</th><th>着差</th><th class="num">人気</th></tr>` +
    res
      .map((r, i) => {
        acc += r.gap;
        const f = field[r.index];
        return `<tr class="${f.isPlayer ? "me" : f.isRival ? "foe" : ""}"><td class="num">${i + 1}</td><td class="num">${f.num}</td><td>${esc(f.name)}</td><td>${i === 0 ? fmtTime(r.time) : margin(r.gap)}</td><td class="num">${f.pop}</td></tr>`;
      })
      .join("");
  $("#rs-again").hidden = current.mode !== "quick";
  $("#rs-versus").hidden = current.mode !== "versus";
  if (current.mode === "versus") renderVersusResult();
  $("#rs-next").onclick = () =>
    next === "ending" ? ending(current.outcome?.triple) : show(next);
  show("result");
}
$("#rs-again").onclick = () => quickRace();

// --- リプレイ (記録した操作を同じレースに流し直す) ---
let replaying = false,
  replayTimer = 0;
$("#rs-replay").onclick = () => {
  if (!current?.recording) return;
  replaying = true;
  replayTimer = 0;
  show("replay");
  game.load(current.recording.params, { replay: current.recording.log });
  game.start();
  game.setCamera("side");
  $("#rp-cam").textContent = "カメラ: 中継";
};
function stopReplay() {
  clearTimeout(replayTimer);
  replaying = false;
  show("result");
}
$("#rp-back").onclick = stopReplay;
$("#rp-cam").onclick = () => {
  const order = Object.keys(CAM_NAMES);
  const next = order[(order.indexOf(game.camMode) + 1) % order.length] ?? "side";
  game.setCamera(next);
  $("#rp-cam").textContent = `カメラ: ${CAM_NAMES[next]}`;
};

// --- 引退 ---
function ending(triple) {
  const c = career;
  const gi = c.history
    .filter((h) => h.className === "GI" && h.place === 1)
    .map((h) => h.name);
  $("#ed-title").textContent = triple
    ? `三冠馬 ${c.horse.name} 誕生!`
    : `${c.horse.name}、引退`;
  $("#ed-text").textContent =
    `${c.races}戦${c.wins}勝、獲得賞金 ${yen(c.money)}。${gi.length ? `GI 勝利: ${gi.join("・")}。` : ""}${triple ? "皐月賞・日本ダービー・菊花賞をすべて制した、歴史に残る名馬です。" : "おつかれさまでした。"}`;
  C.addHall(c, !!triple);
  C.clearSave();
  career = null;
  // オンラインのランキングに送れるよう、成績を取っておく (送るかどうかは本人が決める)
  pendingScore = { horse: c.horse.name, races: c.races, wins: c.wins, money: c.money, triple: !!triple, gi };
  $("#ed-rank").hidden = c.races === 0; // 1 戦もしていない馬は載せない
  $("#ed-rank-msg").textContent = "";
  $("#ed-send").disabled = false;
  if (triple) {
    sound.win();
    confetti();
  }
  show("ending");
}
$("#ed-new").onclick = () => show("select");

// --- オンラインのランキング ---
let pendingScore = null;
$("#ed-send").onclick = async () => {
  const jockey = $("#ed-jockey").value.trim();
  if (!jockey) return ($("#ed-rank-msg").textContent = "騎手名を入れてください");
  $("#ed-send").disabled = true;
  $("#ed-rank-msg").textContent = "送信中…";
  try {
    const r = await Online.submit({ ...pendingScore, jockey });
    $("#ed-rank-msg").textContent = `登録しました。いま ${r.rank} 位です`;
    pendingScore = null;
  } catch (e) {
    $("#ed-rank-msg").textContent = `送れませんでした: ${e.message}`;
    $("#ed-send").disabled = false;
  }
};
$("#btn-rank").onclick = () => show("ranking");

// ---------------- 通信対戦 ----------------
// 部屋 (数字 4 桁) に入った人どうしで、同じシードの同じレースを手元で走らせ、位置とタイムだけを送り合う。
// ほかの人の馬は半透明の色つきの馬で見える (ぶつかりはしない)。順位はゴールのタイムで決める
let vs = null; // { net, code, me, host, players: [{id, name}], times: Map(id → 秒) }
$("#btn-versus").onclick = () => show("versus");
screens.versus = () => {
  $("#vs-join").hidden = !!vs;
  $("#vs-lobby").hidden = !vs;
  if (!vs) return;
  $("#vs-code-show").innerHTML = seg(vs.code, `部屋番号 ${vs.code}`);
  $("#vs-players").innerHTML = vs.players
    .map((p, i) => `<tr class="${p.id === vs.me ? "me" : ""}"><td class="num">${i + 1}</td><td>${esc(p.name)}${p.id === vs.me ? " (あなた)" : ""}</td><td>${p.id === vs.host ? "ホスト" : ""}</td></tr>`)
    .join("");
  const host = vs.me === vs.host;
  $("#vs-start").hidden = !host;
  $("#vs-msg").textContent = host ? `${vs.players.length}人が入っています。そろったらスタート` : "ホストがスタートするのを待っています";
};
function enterRoom(code) {
  const name = $("#vs-name").value.trim();
  if (!name) return ($("#vs-msg").textContent = "名前を入れてください");
  if (!/^\d{4}$/.test(code)) return ($("#vs-msg").textContent = "部屋番号は数字 4 桁です");
  $("#vs-msg").textContent = "つないでいます…";
  const room = { code, me: null, host: null, players: [], times: new Map() };
  room.net = Net.join(code, name, {
    on: (m) => onVersus(room, m),
    onClose: (reason) => {
      if (vs !== room) return;
      vs = null;
      if (raceState && current?.mode === "versus") endRace();
      show("versus");
      $("#vs-msg").textContent = reason;
    },
  });
  vs = room;
}
function onVersus(room, m) {
  if (vs !== room) return;
  if (m.t === "room") {
    Object.assign(room, { me: m.you, host: m.host, players: m.players });
    for (const id of game.remotes?.keys() ?? []) if (!m.players.some((p) => p.id === id)) game.removeRemote(id);
    if (!raceState && $("#versus").hidden === false) screens.versus();
    if (!$("#result").hidden && current?.mode === "versus") renderVersusResult();
  } else if (m.t === "go") {
    const me = room.players.find((p) => p.id === room.me);
    const { race, field, night } = C.versusRace(m.seed, me?.name ?? "あなた");
    room.times = new Map();
    current = { race, field, mode: "versus", night };
    if (raceState) endRace();
    startRace();
  } else if (m.t === "pos" && raceState && current?.mode === "versus") {
    const no = room.players.findIndex((p) => p.id === m.id);
    const name = room.players[no]?.name ?? "";
    game.setRemote(m.id, { name, no: Math.max(0, no), d: m.d, lane: m.lane, v: m.v });
  } else if (m.t === "finish") {
    room.times.set(m.id, m.time);
    if (!$("#result").hidden && current?.mode === "versus") renderVersusResult();
  } else if (m.t === "left") game.removeRemote(m.id);
}
/** 結果画面の「対戦の順位」(ゴールのタイム順。まだ走っている人は下に) */
function renderVersusResult() {
  if (!vs) return;
  const rows = vs.players
    .map((p) => ({ ...p, time: vs.times.get(p.id) }))
    .sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity));
  $("#rs-versus").innerHTML =
    `<h3>対戦の順位</h3><table class="field">${rows
      .map((p, i) => `<tr class="${p.id === vs.me ? "me" : ""}"><td class="num">${p.time == null ? "" : i + 1}</td><td>${esc(p.name)}</td><td class="num">${p.time == null ? "走っています" : fmtTime(p.time)}</td></tr>`)
      .join("")}</table>`;
}
$("#vs-create").onclick = () => enterRoom(Net.newCode());
$("#vs-enter").onclick = () => enterRoom($("#vs-code").value.trim());
$("#vs-start").onclick = () => vs?.net.send({ t: "start" });
function leaveRoom() {
  vs?.net.close();
  vs = null;
}
$("#vs-leave").onclick = () => {
  leaveRoom();
  screens.versus();
  $("#vs-msg").textContent = "";
};
screens.ranking = async () => {
  const el = $("#rank-list");
  el.innerHTML = `<p class="muted">読み込み中…</p>`;
  try {
    const list = await Online.top();
    el.innerHTML = list.length
      ? `<table class="field"><tr><th class="num">順位</th><th>騎手</th><th>馬名</th><th>戦績</th><th class="num">獲得賞金</th></tr>${list
          .map(
            (s, i) =>
              `<tr><td class="num">${i + 1}</td><td>${esc(s.jockey)}</td><td>${esc(s.horse)}${s.triple ? ` <span class="crown">三冠</span>` : ""}</td><td>${s.races}戦${s.wins}勝</td><td class="num">${yen(s.money)}</td></tr>`,
          )
          .join("")}</table>`
      : `<p class="muted">まだ誰も登録していません。キャリアを終えると登録できます。</p>`;
  } catch (e) {
    el.innerHTML = `<p class="muted">ランキングを読み込めませんでした (${esc(e.message)})。通信できる環境で開いてください。</p>`;
  }
};

screens.hall = () => {
  const list = C.hall();
  $("#hall-list").innerHTML = list.length
    ? list
        .map(
          (h) =>
            `<div class="hall-item"><div><b>${esc(h.name)}</b>${h.triple ? ` <span class="crown">三冠</span>` : ""}<small>${h.races}戦${h.wins}勝${h.gi?.length ? `、${h.gi.map(esc).join("、")}` : ""}</small><small>${h.at} 引退</small></div><div>${yen(h.money)}</div></div>`,
        )
        .join("")
    : `<p class="muted">引退した馬がここに並びます。</p>`;
};

// ---------------- 紙吹雪 ----------------
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cv = $("#confetti"),
    g = cv.getContext("2d");
  cv.width = innerWidth;
  cv.height = innerHeight;
  const colors = [
    "#f5c542",
    "#e5484d",
    "#4c9be8",
    "#46c37b",
    "#ffffff",
    "#b78cff",
  ];
  const ps = Array.from({ length: 180 }, () => ({
    x: Math.random() * cv.width,
    y: -20 - Math.random() * cv.height * 0.5,
    vx: (Math.random() - 0.5) * 3,
    vy: 2 + Math.random() * 3,
    r: Math.random() * 6,
    w: 6 + Math.random() * 6,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));
  const t0 = performance.now();
  (function tick(now) {
    g.clearRect(0, 0, cv.width, cv.height);
    for (const p of ps) {
      p.x += p.vx;
      p.y += p.vy;
      p.r += 0.1;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.fillStyle = p.c;
      g.fillRect(-p.w / 2, -3, p.w, 6);
      g.restore();
    }
    if (now - t0 < 4500) requestAnimationFrame(tick);
    else g.clearRect(0, 0, cv.width, cv.height);
  })(t0);
}

// ---------------- 設定 ----------------
function paintToggles() {
  $("#t-sfx").classList.toggle("off", !sound.sfx);
  $("#t-voice").classList.toggle("off", !sound.voice);
}
function toggleSfx() {
  sound.setSfx(!sound.sfx);
  paintToggles();
}
$("#t-sfx").onclick = toggleSfx;
// 画質: 高 (ブルーム・ぼかしあり) / 軽。最初はスマホなら軽にする
const GFX = "jockey-road-gfx";
let gfx = matchMedia("(pointer: coarse)").matches ? "low" : "high";
try {
  gfx = localStorage.getItem(GFX) || gfx;
} catch {}
game.quality = gfx;
const paintGfx = () => {
  $("#t-gfx").textContent = `画質: ${game.quality === "high" ? "高" : "軽"}`;
  $("#t-gfx").title = game.renderer ? (game.gpu ? "WebGPU で描画中" : "WebGL 2 で描画中 (WebGPU が使えない環境)") : "";
};
$("#t-gfx").onclick = () => {
  game.setQuality(game.quality === "high" ? "low" : "high");
  try {
    localStorage.setItem(GFX, game.quality);
  } catch {}
  paintGfx();
};
paintGfx();
$("#t-voice").onclick = () => {
  sound.setVoice(!sound.voice);
  paintToggles();
};
paintToggles();

// ---------------- デモ (タイトルなどの背景) ----------------
let demoTimer = 0,
  demoSeed = 1;
function demo() {
  if (!game.renderer) return;
  const rnd = seeded(demoSeed++ * 977);
  const course = C.COURSES[Math.floor(rnd() * C.COURSES.length)];
  const race = {
    name: "demo",
    course: course.name,
    distance: 1600,
    surface: rnd() < 0.7 ? "芝" : "ダート",
    cls: 5,
    n: 12,
    prize: 0,
    seed: demoSeed,
  };
  const field = C.buildField(
    race,
    {
      name: "デモ",
      coat: "鹿毛",
      style: 1,
      stats: { spd: 62, sta: 62, pow: 62, guts: 62 },
      cond: 2,
    },
    null,
  ).map((f) => ({ ...f, isPlayer: false, cond: C.condFactor(f.cond) }));
  game.load({
    course,
    distance: race.distance,
    surface: race.surface,
    field,
    seed: demoSeed,
    night: rnd() < 0.3,
    demo: true,
    ...C.weatherOf(demoSeed),
  });
  game.start();
}

// ---------------- 起動 ----------------
// スプラッシュ (index.html の #splash) は、準備ができて、かつ最低 2.2 秒見せてから消す
const splashMin = new Promise((ok) => setTimeout(ok, matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 2200));
try {
  await game.init();
  game.setVisible(true);
  demo();
  show("title");
  paintGfx();
  // 公開版だけ: ホーム画面に追加したときオフラインでも遊べるように (開発中とアプリ版では古いファイルが残ると困るので登録しない)
  if ("serviceWorker" in navigator && location.protocol === "https:" && !window.ReactNativeWebView)
    navigator.serviceWorker.register("sw.js").catch(() => {});
  await splashMin;
  $("#splash").classList.add("gone");
  setTimeout(() => $("#splash").remove(), 800);
} catch (e) {
  console.error(e);
  $("#splash-msg").textContent =
    "3D を表示できませんでした。WebGPU か WebGL 2 が使えるブラウザで開いてください。";
}
// 開発・テスト用 (ブラウザのコンソールから触れる)
window.__game = {
  game,
  C,
  get career() {
    return career;
  },
};
