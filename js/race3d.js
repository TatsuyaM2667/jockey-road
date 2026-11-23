// ==================================================================================
// race3d.js — physics.js のレースを 3D で見せる
// ==================================================================================
// world.js の RaceSim (コース・馬・騎手・カメラ) を継承し、毎フレーム:
//   1. プレイヤーの操作を physics.step に渡して時間を進める (1/120 秒刻み)
//   2. 各馬の位置 (d, lane) を 3D のモデルに写す
//   3. カメラを動かし、HUD 用のコールバックを呼ぶ
import * as THREE from "three";
import { pass, uniform, uv, vec2, vec4, float, smoothstep, length, mix } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { RaceSim } from "./world.js";
import { createRace, step, standings, remaining, HORSE_LEN, InputLog } from "./physics.js";
import { WAKU_COLORS } from "./career.js";
import { makeLabel } from "./jockey.js";
import { Effects } from "./fx.js";

export const STEP = 1 / 120;
// 通信対戦のほかの人の馬の色 (枠の色と見分けやすい明るい色。ゴーストの水色とまぎれる青系は使わない)
const REMOTE_COLORS = [0xff7a59, 0xc792ff, 0x7cf29a, 0xffd84d, 0xff6fb5, 0xffffff, 0xb6e36b];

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
    // 粒子 (跳ね上げ・紙吹雪・花火・雨・フラッシュ)。計算は wasm、描画は instanced スプライト
    this.fx = new Effects(this.scene);

    // 大型ビジョン: 別のカメラ (中継の構図) で先頭の馬を小さな画面に描き、ビジョンに貼る
    this.visionRT = new THREE.RenderTarget(480, 136);
    this.visionCam = new THREE.PerspectiveCamera(26, 58 / 16.4, 1, 3000);
    this.frameNo = 0;
    // ゴースト (自己ベストの走り) は半透明の青い馬で見せる
    this.ghostMat = new THREE.MeshBasicMaterial({ color: 0x7fd0ff, transparent: true, opacity: 0.32, depthWrite: false });

    // 後処理 (WebGPU のノードで組む)。画質「高」だけ:
    //   走っている最中 … 光のにじみ (ブルーム) + スピード感の放射ぼかし (速いほど・ムチの瞬間ほど強い)
    //   止まって見せる場面 (発走前・ゴール後) … ブルーム + 被写界深度 (馬にピント、背景をぼかす)
    //   どちらも最後にフィルムの粒子と周辺減光 (ビネット) をうっすら
    const scenePass = pass(this.scene, this.camera);
    const color = scenePass.getTextureNode("output");
    const viewZ = scenePass.getViewZNode();
    this.bloomNode = bloom(color, 0.2, 0.4, 0.9);
    this.speedBlur = uniform(0);
    this.focus = uniform(20);
    const center = vec2(0.5, 0.42);
    // 放射ぼかし: 画面の中心へ向かって 8 回ずらして重ねる (中心はくっきり、端ほど流れる)
    let acc = vec4(0);
    for (let k = 0; k < 8; k++) acc = acc.add(color.sample(center.add(uv().sub(center).mul(float(1).sub(this.speedBlur.mul(k / 8))))));
    const rushed = mix(color, acc.div(8), smoothstep(0.08, 0.55, length(uv().sub(center))));
    const finish = (c) => {
      const graded = film(c.add(this.bloomNode), float(0.12));
      const vignette = smoothstep(1.05, 0.35, length(uv().sub(0.5)));
      return vec4(graded.rgb.mul(mix(float(0.78), float(1), vignette)), 1);
    };
    this.pipeRun = new THREE.RenderPipeline(this.renderer, finish(rushed));
    this.pipeFocus = new THREE.RenderPipeline(this.renderer, finish(dof(color, viewZ, this.focus, 7, 2.2)));
    this.setQuality(this.quality ?? "high");
  }

  /** 画質: high (後処理あり・粒多め) / low (後処理なし・解像度控えめ・粒少なめ・ビジョンの更新を間引く) */
  setQuality(q) {
    this.quality = q;
    if (!this.renderer) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, q === "high" ? 2 : 1.25));
    this.fx.rain.count = q === "high" ? 30000 : 9000;
    this.resize();
  }

  /** 画面に描く (画質に合わせて後処理を通す) */
  draw() {
    if (this.quality !== "high" || !this.pipeRun) return this.renderer.render(this.scene, this.camera);
    const night = this.night, wet = this.weather === "雨";
    this.bloomNode.strength.value = night ? 0.6 : wet ? 0.12 : 0.22;
    this.bloomNode.threshold.value = night ? 0.7 : 0.9;
    // ぼかしは止まって見せる場面だけ (走っている最中は見たい物がぼけると困る)
    const focusOn = (this.camMode === "finish" || (this.camMode === "gate" && !this.running)) && this.player;
    if (focusOn) {
      this.focus.value = this.camera.position.distanceTo(this.player.root.position);
      this.pipeFocus.render();
    } else {
      // 騎手カメラで速いとき・ムチの瞬間に、画面の端を流す
      const v = this.player && this.camMode === "jockey" ? this.player.v : 0;
      const target = Math.min(0.06, Math.max(0, v - 15) * 0.012 + this.kick * 0.05);
      this.speedBlur.value += (target - this.speedBlur.value) * 0.15;
      this.pipeRun.render();
    }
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
    const r = this.renderer;
    panel.visible = false;
    r.setRenderTarget(this.visionRT);
    r.render(this.scene, this.visionCam);
    r.setRenderTarget(null);
    panel.visible = true;
  }

  /** ゴースト (前に記録した走り) を用意する。data = saveGhost で保存したもの */
  makeGhost(data) {
    if (this.ghost) this.scene.remove(this.ghost.root);
    this.ghost = null;
    if (!data) return;
    const { params, log } = data;
    const sim = createRace({ track: this.track, distance: params.distance, surface: params.surface, going: params.going, field: params.field, seed: params.seed });
    const index = sim.runners.findIndex((r) => r.isPlayer);
    this.ghost = { sim, input: new InputLog(log), index, time: data.time, ...this.phantom(this.ghostMat) };
  }

  /** 半透明の 1 色の馬 (ゴーストと、通信対戦のほかの人)。レースの計算には入らず、見えるだけ */
  phantom(material) {
    const model = cloneSkinned(this.horseProto);
    model.scale.setScalar(this.protoScale);
    if (this.protoAlongX) model.rotation.y = -Math.PI / 2;
    model.traverse((o) => {
      if (o.isMesh) {
        o.material = material;
        o.castShadow = false;
      }
    });
    const root = new THREE.Group();
    root.add(model);
    const mixer = new THREE.AnimationMixer(model);
    const act = mixer.clipAction(this.gallop);
    act.play();
    this.scene.add(root);
    return { root, mixer, act };
  }

  /**
   * 通信対戦のほかの人の位置を受け取る (1 秒に 10 回くらい)。
   * 届く間は前の位置から速さで先読みして動かし、カクつかないようにする。no = 表示用の番号 (色と名札)
   */
  setRemote(id, { name, no, d, lane, v }) {
    this.remotes ??= new Map();
    let r = this.remotes.get(id);
    if (!r) {
      const color = REMOTE_COLORS[no % REMOTE_COLORS.length];
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false });
      r = { ...this.phantom(mat), d: 0, lane: 1, v: 0, at: 0 };
      const label = makeLabel({ num: no + 1, name, color: `#${color.toString(16).padStart(6, "0")}` });
      label.position.set(0, this.horseHeight + 1.0, 0);
      r.root.add(label);
      this.remotes.set(id, r);
    }
    Object.assign(r, { d, lane, v, at: performance.now() });
  }

  removeRemote(id) {
    const r = this.remotes?.get(id);
    if (!r) return;
    this.scene.remove(r.root);
    this.remotes.delete(id);
  }

  clearRemotes() {
    for (const id of [...(this.remotes?.keys() ?? [])]) this.removeRemote(id);
  }

  updateRemotes(dt) {
    if (!this.remotes?.size || !this.sim) return;
    const now = performance.now();
    for (const r of this.remotes.values()) {
      const ahead = r.v * Math.min(1, (now - r.at) / 1000); // 次が届くまでの先読み (長くても 1 秒ぶん)
      const p = this.track.at(this.sim.startS + r.d + ahead, r.lane);
      r.root.position.set(p.x, 0, p.z);
      r.root.rotation.y = Math.atan2(p.dx, p.dz);
      r.act.timeScale = Math.max(0.35, r.v / 15);
      r.mixer.update(dt);
    }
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
    this.fx.reset({ dirt: this.dirt, wet, rain: weather === "雨", stand: this.stand, standLen: this.standLen, quality: this.quality, night });
    this.celebrated = false;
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
    if (this.visionPanel) {
      this.visionPanel.material.map = this.visionRT.texture;
      // WebGPURenderer で描いた絵 (レンダーターゲット) は上下が逆に貼られる (WebGPU・WebGL 2 どちらでも) ので反転する
      const uvs = this.visionPanel.geometry.attributes.uv;
      for (let i = 0; i < uvs.count; i++) uvs.setY(i, 1 - uvs.getY(i));
    }
    this.makeGhost(demo ? null : ghost);
    this.clearRemotes();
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
    this.updateRemotes(dt);
    this.updateParticles(dt);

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

  // 粒子: 走っている馬の位置・向き・速さを wasm に渡して跳ね上げを進め、雨・紙吹雪も進める
  updateParticles(dt) {
    const horses = this.horses.map((h) => ({
      x: h.root.position.x,
      z: h.root.position.z,
      dx: Math.sin(h.root.rotation.y),
      dz: Math.cos(h.root.rotation.y),
      v: h.v,
    }));
    this.fx.update(dt, horses, this.camera.position, this.quality);
  }

  /** 自分の馬が勝ったときの演出 (main.js から呼ぶ)。big = GI など大きいレース */
  celebrate(big) {
    if (this.celebrated || !this.player) return;
    this.celebrated = true;
    const p = this.player.root.position, out = this.track.outward(this.player.s);
    const sky = new THREE.Vector3(p.x - out.x * 90, 0, p.z - out.z * 90); // 内馬場のほう
    const along = new THREE.Vector3(-out.z, 0, out.x);
    const fireworks = this.night || big;
    this.fx.celebrate(p, sky, along, { fireworks });
    this.fx.setFlash(big ? 0.05 : 0.025);
    setTimeout(() => this.fx.setFlash(0.006), 4000);
    // ゴールの横顔を見せたあと、花火の上がる空を見上げるカメラへ
    if (fireworks) setTimeout(() => { if (this.camMode === "finish") this.camMode = "victory"; }, 1500);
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
    } else if (this.camMode === "victory") {
      // 外ラチの外から、馬ごしに内馬場の空 (花火) を見上げる
      pos = new THREE.Vector3(p.x + out.x * 18 - p.dx * 4, 2.2, p.z + out.z * 18 - p.dz * 4);
      look = new THREE.Vector3(p.x - out.x * 60, 22, p.z - out.z * 60);
      fov = 58;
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
