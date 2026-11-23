// ==================================================================================
// race3d.js — physics.js のレースを 3D で見せる
// ==================================================================================
// world.js の RaceSim (コース・馬・騎手・カメラ) を継承し、毎フレーム:
//   1. プレイヤーの操作を physics.step に渡して時間を進める (1/120 秒刻み)
//   2. 各馬の位置 (d, lane) を 3D のモデルに写す
//   3. カメラを動かし、HUD 用のコールバックを呼ぶ
import * as THREE from "three";
import { RaceSim } from "./world.js";
import {
  createRace,
  step,
  standings,
  remaining,
  HORSE_LEN,
  InputLog,
} from "./physics.js";
import { WAKU_COLORS } from "./career.js";
import { clone as cloneSkinned } from "../vendor/SkeletonUtils.js";
import { EffectComposer } from "../vendor/postprocessing/EffectComposer.js";
import { RenderPass } from "../vendor/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "../vendor/postprocessing/UnrealBloomPass.js";
import { BokehPass } from "../vendor/postprocessing/BokehPass.js";
import { OutputPass } from "../vendor/postprocessing/OutputPass.js";

export const STEP = 1 / 120;
const KICK_N = 1024; // 蹄が跳ね上げる砂・芝の粒 (使い回す)
const RAIN_N = 1500; // 雨粒 (カメラの周りだけに降らせる)
// 丸い粒の絵 (四角い点にならないように)
function dotTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d"),
    grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.6, "rgba(255,255,255,.8)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

export class GameRace extends RaceSim {
  constructor(canvas, cb = {}) {
    super(canvas, cb);
    this.onEvents = cb.onEvents;
    this.input = { mode: "cruise", lane: 0, whip: false };
    this.timeScale = 1;
    this.shake = 0;
    this.acc = 0;
    this.camMode = "jockey";
    this.orbit = 0;
    this.kick = 0; // ムチの瞬間に画角を広げる量 (0〜1)
    this.roll = 0;
  }

  async init() {
    await super.init();
    // 跳ね上げ: 1 つの Points に全頭ぶんをまとめる (描画は 1 回)
    const kg = new THREE.BufferGeometry();
    kg.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(KICK_N * 3).fill(-50), 3),
    );
    this.kickVel = new Float32Array(KICK_N * 3);
    this.kickNext = 0;
    this.kickPts = new THREE.Points(
      kg,
      new THREE.PointsMaterial({
        size: 0.22,
        map: dotTexture(),
        transparent: true,
        depthWrite: false,
        alphaTest: 0.05,
      }),
    );
    this.kickPts.frustumCulled = false;
    // 雨: 短い線をカメラの周りの箱の中に降らせ、下まで落ちたら上へ戻す
    const rg = new THREE.BufferGeometry();
    const rp = new Float32Array(RAIN_N * 6);
    for (let i = 0; i < RAIN_N; i++) {
      const x = (Math.random() - 0.5) * 80,
        y = Math.random() * 40,
        z = (Math.random() - 0.5) * 80;
      rp.set([x, y, z, x + 0.05, y + 0.9, z], i * 6);
    }
    rg.setAttribute("position", new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(
      rg,
      new THREE.LineBasicMaterial({
        color: 0xc8d2dc,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      }),
    );
    this.rain.frustumCulled = false;
    this.scene.add(this.kickPts, this.rain);

    // 大型ビジョン: 別のカメラ (中継の構図) で先頭の馬を小さな画面に描き、ビジョンに貼る
    this.visionRT = new THREE.WebGLRenderTarget(480, 136);
    this.visionCam = new THREE.PerspectiveCamera(26, 58 / 16.4, 1, 3000);
    this.frameNo = 0;
    // ゴースト (自己ベストの走り) は半透明の青い馬で見せる
    this.ghostMat = new THREE.MeshBasicMaterial({
      color: 0x7fd0ff,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });

    // 後処理: 光のにじみ (ブルーム) と、ゴール後・発走前の背景ぼかし (被写界深度)。
    // 描画が重くなるので「画質: 軽」では使わない
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      samples: 4, // 後処理を通すと renderer の antialias が効かないので、ここで MSAA
    });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(size.clone().multiplyScalar(0.5), 0.2, 0.4, 0.9);
    this.bokeh = new BokehPass(this.scene, this.camera, {
      focus: 20,
      aperture: 0.0012,
      maxblur: 0.004,
    });
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.bokeh);
    this.composer.addPass(new OutputPass());
    this.setQuality(this.quality ?? "high");
  }

  /** 画質: high (後処理あり) / low (後処理なし・解像度控えめ・ビジョンの更新を間引く) */
  setQuality(q) {
    this.quality = q;
    if (!this.renderer) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, q === "high" ? 2 : 1.25));
    this.resize();
  }

  resize() {
    super.resize();
    if (!this.composer) return;
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer.setPixelRatio(1);
    this.composer.setSize(s.x, s.y);
  }

  /** 画面に描く (画質に合わせて後処理を通す) */
  draw() {
    if (this.quality !== "high" || !this.composer) return this.renderer.render(this.scene, this.camera);
    const night = this.night, wet = this.weather === "雨";
    this.bloom.strength = night ? 0.55 : wet ? 0.12 : 0.2;
    this.bloom.threshold = night ? 0.72 : 0.9;
    // ぼかしは止まって見せる場面だけ (走っている最中は見たい物がぼけると困る)
    const focusOn = (this.camMode === "finish" || (this.camMode === "gate" && !this.running)) && this.player;
    this.bokeh.enabled = !!focusOn;
    if (focusOn) this.bokeh.uniforms.focus.value = this.camera.position.distanceTo(this.player.root.position);
    this.composer.render();
  }

  // 大型ビジョンの映像: 先頭の馬を外ラチの外から追う。数フレームに 1 回だけ描く (重さ対策)
  drawVision(order) {
    const panel = this.visionPanel;
    if (!panel || !order.length) return;
    if (this.frameNo++ % (this.quality === "high" ? 2 : 5)) return;
    const h = order[0], tr = this.track;
    const p = tr.at(h.s, h.lane), out = tr.outward(h.s);
    this.visionCam.position.set(p.x + out.x * 48 - p.dx * 6, 11, p.z + out.z * 48 - p.dz * 6);
    this.visionCam.lookAt(p.x + p.dx * 4, 1.5, p.z + p.dz * 4);
    const r = this.renderer, auto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false; // 影はメインの描画で作ったものを使い回す
    panel.visible = false;
    r.setRenderTarget(this.visionRT);
    r.render(this.scene, this.visionCam);
    r.setRenderTarget(null);
    panel.visible = true;
    r.shadowMap.autoUpdate = auto;
  }

  /** ゴースト (前に記録した走り) を用意する。data = saveGhost で保存したもの */
  makeGhost(data) {
    if (this.ghost) this.scene.remove(this.ghost.root);
    this.ghost = null;
    if (!data) return;
    const { params, log } = data;
    const sim = createRace({ track: this.track, distance: params.distance, surface: params.surface, going: params.going, field: params.field, seed: params.seed });
    const model = cloneSkinned(this.horseProto);
    model.scale.setScalar(this.protoScale);
    if (this.protoAlongX) model.rotation.y = -Math.PI / 2;
    model.traverse((o) => {
      if (o.isMesh) {
        o.material = this.ghostMat;
        o.castShadow = false;
      }
    });
    const root = new THREE.Group();
    root.add(model);
    const mixer = new THREE.AnimationMixer(model);
    const act = mixer.clipAction(this.gallop);
    act.play();
    this.scene.add(root);
    const index = sim.runners.findIndex((r) => r.isPlayer);
    this.ghost = { sim, input: new InputLog(log), root, mixer, act, index, time: data.time };
  }

  /** いまのレースを、あとでリプレイ・ゴーストにできる形で返す */
  recording() {
    return { params: this.lastLoad, log: this.rec.log };
  }

  /**
   * レースを用意する。field は physics 用 (cond は倍率) に、表示用の waku / num / coat が付いたもの。
   * demo = true ならプレイヤーなしで走らせ、カメラをゆっくり回す (タイトル画面の背景)。
   */
  load(params, { replay = null, ghost = null } = {}) {
    const {
      course,
      distance,
      surface,
      field,
      seed = 1,
      night = false,
      demo = false,
      weather = "晴",
      going = "良",
    } = params;
    this.lastLoad = params;
    // replay = 記録した操作 (InputLog の中身)。あればプレイヤーの操作の代わりに流す
    this.playback = replay ? new InputLog(replay) : null;
    this.rec = new InputLog();
    this.stepNo = 0;
    document.documentElement.dataset.theme = night ? "dark" : "light";
    this.weather = weather;
    this.applyTheme(); // 景色 (照明・窓) は setup の中で夜かどうかを見て作る
    this.setup({
      course: {
        straightMeters: course.straight,
        turn: course.turn,
        category: "中央",
      },
      distance,
      surface,
      field: field.map((f) => ({
        name: f.name,
        coat: f.coat,
        waku: f.waku,
        num: f.num,
        silk: WAKU_COLORS[(f.waku ?? 1) - 1],
        style: f.style,
      })),
      scores: field.map(() => 0),
    });
    this.sim = createRace({
      track: this.track,
      distance,
      surface,
      going,
      field,
      seed,
    });
    // 濡れた走路は暗く、少しつやが出る (空が映る)
    const wet = ["良", "稍重", "重", "不良"].indexOf(going);
    this.road.material.color.setScalar(1 - wet * 0.1);
    this.road.material.roughness = 0.95 - wet * 0.12;
    this.road.material.envMapIntensity = 0.25 + wet * 0.2; // 乾いた走路は空をほとんど映さない
    this.rain.visible = weather === "雨";
    this.kickPts.material.color.set(
      this.dirt
        ? wet >= 2
          ? 0x6e5236
          : 0xb89468
        : wet >= 2
          ? 0x4a4026
          : 0x7d6a40,
    );
    this.kickPts.geometry.attributes.position.array.fill(-50);
    this.finishCut = false;
    this.roll = this.kick = 0;
    this.demo = demo;
    this.horses.forEach((h, i) => {
      h.isPlayer = !!field[i].isPlayer;
      // 名札: 自分の馬は「馬番 + 馬名」、ほかは馬番だけ
      h.root.children.forEach((o) => {
        if (o.userData.label)
          o.visible =
            !demo &&
            (h.isPlayer
              ? o.userData.label === "name"
              : o.userData.label === "num");
      });
    });
    this.player = this.horses.find((h) => h.isPlayer) ?? null;
    this.input = { mode: "cruise", lane: 0, whip: false };
    this.timeScale = 1;
    this.acc = 0;
    this.t = 0;
    this.camMode = demo ? "orbit" : "gate";
    this.camera.fov = 32;
    this.camera.updateProjectionMatrix();
    this.placeFromSim();
    if (this.visionPanel) this.visionPanel.material.map = this.visionRT.texture;
    this.makeGhost(demo ? null : ghost);
  }

  /** ゲートが開く: 全馬が走り出す */
  start() {
    if (!this.sim || this.running) return;
    for (const h of this.horses) {
      h.act.reset().play();
      if (h.idle) h.idle.crossFadeTo(h.act, 0.4, false);
    }
    this.running = true;
    this.clock.start();
  }

  setCamera(mode) {
    this.camMode = mode;
    if (this.controls) this.controls.enabled = false;
  }

  consumeInput() {
    const i = { ...this.input };
    this.input.lane = 0;
    this.input.whip = false;
    return i;
  }

  placeFromSim() {
    const sim = this.sim,
      tr = this.track;
    this.horses.forEach((h, i) => {
      const r = sim.runners[i];
      h.s = sim.startS + r.d;
      h.lane = r.lane;
      h.v = r.v;
      const p = tr.at(h.s, h.lane);
      h.root.position.set(p.x, 0, p.z);
      h.root.rotation.y = Math.atan2(p.dx, p.dz);
    });
  }

  frame() {
    if (!this.visible || !this.scene) return;
    const real = Math.min(this.clock.running ? this.clock.getDelta() : 0, 0.05);
    const sim = this.sim;
    if (!sim) return this.draw();

    // 写真判定の演出: 自分の馬がゴール前で競っていたらスローモーション
    const me = this.player && sim.runners[this.player.index];
    if (me && !me.finished && remaining(sim, me) < 40) {
      const close = sim.runners.some(
        (o) =>
          o !== me && !o.finished && Math.abs(o.d - me.d) < HORSE_LEN * 1.6,
      );
      this.timeScale +=
        ((close ? 0.35 : 1) - this.timeScale) * Math.min(1, real * 6);
    } else this.timeScale += (1 - this.timeScale) * Math.min(1, real * 3);
    const dt = real * this.timeScale;

    if (this.running) {
      this.acc += dt;
      const g = this.ghost;
      while (this.acc >= STEP) {
        let input = {};
        if (this.playback) input = this.playback.at(this.stepNo);
        else if (!this.demo) {
          input = this.consumeInput();
          this.rec.record(this.stepNo, input);
        }
        step(sim, STEP, input);
        if (g && !g.sim.done) {
          step(g.sim, STEP, g.input.at(this.stepNo));
          g.sim.events.length = 0;
        }
        this.stepNo++;
        this.acc -= STEP;
      }
      this.t = sim.t;
      if (sim.events.length) this.onEvents?.(sim.events.splice(0));
    }
    this.placeFromSim();
    if (this.ghost) {
      const g = this.ghost, gr = g.sim.runners[g.index];
      const p = this.track.at(g.sim.startS + gr.d, gr.lane);
      g.root.position.set(p.x, 0, p.z);
      g.root.rotation.y = Math.atan2(p.dx, p.dz);
      g.act.timeScale = Math.max(0.35, gr.v / 15);
      g.mixer.update(this.running ? dt : 0);
    }
    this.updateParticles(dt, real);

    // ゴールしたら、横から見るカメラに切り替える (見せ場)
    if (me?.finished && !this.finishCut && !this.demo) {
      this.finishCut = true;
      this.camMode = "finish";
    }

    // 脚の動き・騎手の上下・腕 (押しているとき・ムチのときは大きく)
    this.horses.forEach((h, i) => {
      const r = sim.runners[i];
      h.act.timeScale = Math.max(0.35, h.v / 15);
      h.mixer.update(dt);
      h.phase += dt * h.v * 0.45;
      const j = h.root.children[1];
      if (!j) return;
      const run = Math.min(1, h.v / 10);
      j.position.y = this.horseHeight * 0.72 + Math.sin(h.phase) * 0.05 * run;
      const push =
        r.whipT > 0
          ? 0.45
          : r.mode === "push" && !r.finished
            ? 0.24
            : r.mode === "hold"
              ? 0.04
              : 0.1;
      if (j.userData.arms)
        j.userData.arms.rotation.x = Math.sin(h.phase + 1.2) * push * run;
    });

    // 騎手カメラは発馬機の後ろから始まるので、走り出したら発馬機を隠す (屋根が視界をふさぐ)。
    // 自分の名札も、真後ろから見ているときは邪魔なので消す
    if (this.gate)
      this.gate.visible = !(
        this.running &&
        this.camMode === "jockey" &&
        sim.t < 12
      );
    if (this.player && !this.demo)
      this.player.root.children.forEach((o) => {
        if (o.userData.label === "name") o.visible = this.camMode !== "jockey";
      });

    const order = standings(sim).map((r) => this.horses[r.index]);
    this.updateCamera(order, real);
    this.drawVision(order);
    this.draw();
    this.onFrame?.(sim);
    if (
      sim.done &&
      this.running &&
      sim.t > Math.max(...sim.runners.map((r) => r.finishT)) + 4
    )
      this.stop();
  }

  // 跳ね上げ (走っている馬の後ろ脚の位置から、後ろ上へ飛ばして重力で落とす) と雨
  updateParticles(dt, real) {
    const pos = this.kickPts.geometry.attributes.position,
      a = pos.array,
      vel = this.kickVel;
    const rate = this.dirt ? 50 : 28; // 1 頭・1 秒あたりの粒の数 (ダートのほうが砂が舞う)
    for (const h of this.horses) {
      if (h.v < 8 || !dt) continue;
      h.kickAcc = (h.kickAcc ?? 0) + rate * dt * Math.min(1, (h.v - 8) / 8);
      const fx = Math.sin(h.root.rotation.y),
        fz = Math.cos(h.root.rotation.y);
      while (h.kickAcc >= 1) {
        h.kickAcc--;
        const i = this.kickNext++ % KICK_N,
          side = (Math.random() - 0.5) * 0.7;
        a[i * 3] = h.root.position.x - fx * 1.0 + fz * side;
        a[i * 3 + 1] = 0.1;
        a[i * 3 + 2] = h.root.position.z - fz * 1.0 - fx * side;
        const back = h.v * (0.15 + Math.random() * 0.2);
        vel[i * 3] = fx * (h.v - back) + (Math.random() - 0.5) * 1.5;
        vel[i * 3 + 1] = 1.5 + Math.random() * 2.5;
        vel[i * 3 + 2] = fz * (h.v - back) + (Math.random() - 0.5) * 1.5;
      }
    }
    for (let i = 0; i < KICK_N; i++) {
      if (a[i * 3 + 1] < -1) continue;
      vel[i * 3 + 1] -= 9.8 * dt;
      a[i * 3] += vel[i * 3] * dt;
      a[i * 3 + 1] += vel[i * 3 + 1] * dt;
      a[i * 3 + 2] += vel[i * 3 + 2] * dt;
      if (a[i * 3 + 1] < 0) a[i * 3 + 1] = -50; // 地面に落ちたら消す
    }
    pos.needsUpdate = true;

    if (!this.rain.visible) return;
    const rp = this.rain.geometry.attributes.position,
      r = rp.array,
      c = this.camera.position;
    const fall = 22 * real;
    for (let i = 0; i < RAIN_N; i++) {
      const k = i * 6;
      r[k + 1] -= fall;
      r[k + 4] -= fall;
      // カメラから離れた粒・地面に着いた粒は、カメラの近くの上空へ戻す
      if (
        r[k + 1] < 0 ||
        Math.abs(r[k] - c.x) > 40 ||
        Math.abs(r[k + 2] - c.z) > 40
      ) {
        const x = c.x + (Math.random() - 0.5) * 80,
          y = 20 + Math.random() * 20,
          z = c.z + (Math.random() - 0.5) * 80;
        r.set([x, y, z, x + 0.05, y + 0.9, z], k);
      }
    }
    rp.needsUpdate = true;
  }

  // カメラ:
  //   gate   … 発走前。ゲートの斜め前から全体を見る
  //   jockey … 自分の馬の真後ろ・少し上 (スピード感のため画角を速さに合わせて広げる)
  //   side   … 外ラチの外から自分の馬を横に追う (中継の構図)
  //   aerial … 上空から
  //   orbit  … タイトル画面用。集団の周りをゆっくり回る
  //   finish … ゴール直後。外ラチ側の少し前・低い位置から、自分の馬を見る
  updateCamera(order, real) {
    if (!this.horses.length) return;
    const tr = this.track;
    const focus = this.player ?? order[0];
    const p = tr.at(focus.s, focus.lane);
    const out = tr.outward(focus.s);
    let pos,
      look,
      fov = 32;
    if (this.camMode === "gate" && !this.running) {
      const mid = tr.at(focus.s, 10);
      pos = new THREE.Vector3(
        mid.x + mid.dx * 26 + out.x * 16,
        6,
        mid.z + mid.dz * 26 + out.z * 16,
      );
      look = new THREE.Vector3(mid.x, 1.2, mid.z);
    } else if (this.camMode === "jockey" || this.camMode === "gate") {
      pos = new THREE.Vector3(
        p.x - p.dx * 9.5 + out.x * 0.8,
        3.7,
        p.z - p.dz * 9.5 + out.z * 0.8,
      );
      look = new THREE.Vector3(p.x + p.dx * 14, 1.2, p.z + p.dz * 14);
      fov = 52 + Math.max(0, focus.v - 14) * 2.2;
    } else if (this.camMode === "finish") {
      pos = new THREE.Vector3(
        p.x + out.x * 10 + p.dx * 12,
        1.8,
        p.z + out.z * 10 + p.dz * 12,
      );
      look = new THREE.Vector3(p.x, 1.6, p.z);
      fov = 34;
    } else if (this.camMode === "aerial") {
      pos = new THREE.Vector3(
        p.x - p.dx * 30 + out.x * 40,
        70,
        p.z - p.dz * 30 + out.z * 40,
      );
      look = new THREE.Vector3(p.x + p.dx * 20, 0, p.z + p.dz * 20);
      fov = 45;
    } else if (this.camMode === "orbit") {
      this.orbit += real * 0.12;
      const c = tr.at(focus.s, 8);
      pos = new THREE.Vector3(
        c.x + Math.cos(this.orbit) * 38,
        9,
        c.z + Math.sin(this.orbit) * 38,
      );
      look = new THREE.Vector3(c.x, 1.5, c.z);
      fov = 40;
    } else {
      pos = new THREE.Vector3(
        p.x + out.x * 32 + p.dx * 6,
        9,
        p.z + out.z * 32 + p.dz * 6,
      );
      look = new THREE.Vector3(p.x, 1.4, p.z);
      fov = 30;
    }
    const k =
      this.t === 0 && !this.running && this.camMode !== "orbit"
        ? 1
        : 1 - Math.exp(-real * 5);
    this.camPos.lerp(pos, k);
    this.camLook.lerp(look, Math.min(1, k * 1.5));
    this.camera.position.copy(this.camPos);
    // ムチを入れたときの揺れ
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - real * 2.5);
      this.camera.position.x += (Math.random() - 0.5) * this.shake * 0.5;
      this.camera.position.y += (Math.random() - 0.5) * this.shake * 0.3;
    }
    this.camera.lookAt(this.camLook);
    // 騎手カメラ: 進路を変えると、曲がる向きに少し傾く (横の速さに合わせて)
    if (this.camMode === "jockey" && this.player) {
      const r = this.sim.runners[this.player.index];
      const lv = Math.max(-2, Math.min(2, r.laneTarget - r.lane));
      this.roll +=
        (-lv * 0.035 * tr.mirror - this.roll) * Math.min(1, real * 4);
      this.camera.rotateZ(this.roll);
    }
    // ムチの瞬間に画角をぐっと広げ、すぐ戻す (加速の感じ)
    this.kick = Math.max(0, this.kick - real * 2.2);
    if (this.camMode === "jockey") fov += this.kick * 7;
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * Math.min(1, real * 3);
      this.camera.updateProjectionMatrix();
    }
    this.sun.position.set(this.camLook.x + 60, 120, this.camLook.z + 40);
    this.sun.target.position.copy(this.camLook);
  }
}
