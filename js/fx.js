// ==================================================================================
// fx.js — 粒子と光の演出 (計算は WebAssembly、描画は WebGPU のシェーダー)
// ==================================================================================
// どれも「1 種類 = 描画 1 回」の instanced スプライトで、数万粒でも軽い。
//   跳ね上げ (砂・芝) … 位置は wasm (fx_kick) が計算し、毎フレーム GPU に送る
//   紙吹雪・花火     … 同じく wasm (fx_burst / fx_sparks)。色は HDR (明るすぎる値) にしてブルームで光らせる
//   雨              … CPU では何もしない。粒の番号から位置と落ちる量をシェーダーで決める
//   スタンドのフラッシュ … 同じくシェーダーだけ。ゴールの瞬間に客席がカメラのフラッシュで瞬く
import * as THREE from "three";
import { Fn, instancedDynamicBufferAttribute, instanceIndex, hash, uniform, uv, vec2, vec3, float, floor, time, smoothstep, length, step, select } from "three/tsl";
import { engine } from "./physics.js";

const KICK_N = engine.fx_count(1);
const SPARK_N = engine.fx_count(2);
const MAX_HORSES = 24;
// wasm のメモリ上の配列 (メモリが増えると作り直しが要るので、使うたびに作る)
const f32 = (k, n) => new Float32Array(engine.memory.buffer, engine.fx_ptr(k), n);
// スプライトの四角を、ふちがぼけた丸に見せる
const softDot = Fn(() => smoothstep(0.5, 0.12, length(uv().sub(0.5))));
// GLSL と WGSL で負の数の余りの扱いが違うので、自前で floor を使って割る
const wrap = (a, b) => a.sub(b.mul(floor(a.div(b))));

function sprites(count, material) {
  const s = new THREE.Sprite(material);
  s.count = count;
  s.frustumCulled = false; // 粒ごとに位置が違うので、まとめて画面外判定はしない
  return s;
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.t = 0;
    this.sparkUntil = 0;

    // --- 跳ね上げ ---
    this.kickAttr = new THREE.InstancedBufferAttribute(new Float32Array(KICK_N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const kickPos = instancedDynamicBufferAttribute(this.kickAttr);
    const km = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
    this.kickColor = uniform(new THREE.Color(0x7d6a40));
    this.kickLight = uniform(1); // 粒は光の計算をしないので、夜は手で暗くする
    km.positionNode = kickPos;
    km.colorNode = this.kickColor.mul(hash(instanceIndex).mul(0.5).add(0.75)).mul(this.kickLight); // 粒ごとに少し明るさを変える
    km.opacityNode = softDot().mul(0.9);
    // 地面の下に隠した粒は大きさ 0 (描かない)
    km.scaleNode = select(kickPos.y.lessThan(-10), float(0), hash(instanceIndex.add(17)).mul(0.11).add(0.06));
    this.kick = sprites(KICK_N, km);

    // --- 紙吹雪・花火 ---
    this.sparkPos = new THREE.InstancedBufferAttribute(new Float32Array(SPARK_N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.sparkCol = new THREE.InstancedBufferAttribute(new Float32Array(SPARK_N * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const sp = instancedDynamicBufferAttribute(this.sparkPos), sc = instancedDynamicBufferAttribute(this.sparkCol);
    const sm = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    sm.positionNode = sp;
    sm.colorNode = sc.xyz.mul(2.4); // 1 を超える明るさ → ブルームでにじむ
    sm.opacityNode = sc.w.mul(softDot());
    sm.scaleNode = select(sp.y.lessThan(-10), float(0), float(0.35));
    this.sparks = sprites(SPARK_N, sm);
    this.sparks.visible = false;

    // --- 雨 (GPU だけ) ---
    // 粒の番号 → 90m 四方のどこか。カメラが動いても粒は世界に固定 (いっしょに動かない) で、範囲だけついてくる
    this.rainCenter = uniform(new THREE.Vector3());
    this.rainOn = uniform(0);
    const rm = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const h1 = hash(instanceIndex), h2 = hash(instanceIndex.add(7919)), h3 = hash(instanceIndex.add(104729));
    const span = float(90);
    const rx = this.rainCenter.x.add(wrap(h1.mul(span).sub(this.rainCenter.x), span)).sub(45);
    const rz = this.rainCenter.z.add(wrap(h2.mul(span).sub(this.rainCenter.z), span)).sub(45);
    const ry = float(42).sub(wrap(time.mul(h3.mul(6).add(22)).add(h3.mul(42)), float(42)));
    rm.positionNode = vec3(rx, ry, rz);
    rm.scaleNode = vec2(0.016, h3.mul(0.5).add(0.6)); // 細長い = 落ちる雨の筋
    rm.colorNode = vec3(0.78, 0.83, 0.9);
    rm.opacityNode = this.rainOn.mul(0.24);
    this.rain = sprites(30000, rm);
    this.rain.visible = false;

    // --- スタンドのフラッシュ (GPU だけ) ---
    this.flashRate = uniform(0); // 1 コマあたりに光る割合
    this.flashLen = uniform(300);
    const fm = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const tier = floor(hash(instanceIndex.add(31)).mul(3));
    fm.positionNode = vec3(hash(instanceIndex.add(5)).sub(0.5).mul(this.flashLen), tier.mul(5).add(5.6), tier.mul(7).sub(5.2));
    const tick = floor(time.mul(14));
    const on = step(float(1).sub(this.flashRate), hash(instanceIndex.toFloat().add(tick.mul(9973.1))));
    fm.colorNode = vec3(1, 0.97, 0.9).mul(7);
    fm.opacityNode = on.mul(softDot());
    fm.scaleNode = float(1.1);
    this.flashes = sprites(1500, fm);
    this.flashes.visible = false;

    scene.add(this.kick, this.sparks, this.rain);
    this.horseIn = new Float32Array(MAX_HORSES * 5);
  }

  /** レースが変わったとき: 粒を消し、砂・芝の色と雨、フラッシュを付ける場所 (スタンド) を合わせる */
  reset({ dirt, wet, rain, stand, standLen, quality, night }) {
    engine.fx_clear();
    this.kickLight.value = night ? 0.45 : 1;
    this.kickColor.value.set(dirt ? (wet >= 2 ? 0x6e5236 : 0xb89468) : wet >= 2 ? 0x4a4026 : 0x7d6a40);
    this.dirt = dirt;
    this.rain.visible = rain;
    this.rainOn.value = rain ? 1 : 0;
    this.rain.count = quality === "high" ? 30000 : 9000;
    this.flashes.removeFromParent();
    if (stand) {
      stand.add(this.flashes);
      this.flashLen.value = standLen;
    }
    this.setFlash(0);
    this.sparkUntil = 0;
    this.sparks.visible = false;
  }

  /** スタンドのフラッシュの量 (0 = なし、0.02 くらいでゴールの瞬間らしい) */
  setFlash(rate) {
    this.flashRate.value = rate;
    this.flashes.visible = rate > 0;
  }

  /**
   * 勝ったときのお祝い。near = 自分の馬のあたり (紙吹雪)、sky = 内馬場の上空の真下、along = コースの向き。
   * 夜や大レースは花火も上げる
   */
  celebrate(near, sky, along, { fireworks }) {
    if (fireworks) {
      // 内馬場の上空に、少しずつ時間をずらして打ち上げる (コースに沿って左右に散らす)
      for (let k = 0; k < 10; k++)
        setTimeout(() => {
          const off = (Math.random() - 0.5) * 140;
          engine.fx_burst(1, sky.x + along.x * off, 30 + Math.random() * 25, sky.z + along.z * off, 1000, 16 + Math.random() * 8, Math.random());
          this.sparkUntil = Math.max(this.sparkUntil, this.t + 4);
        }, 600 + k * 450);
    }
    engine.fx_burst(0, near.x, 5, near.z, 1400, 0, -1);
    this.sparkUntil = this.t + 9;
  }

  /** 毎フレーム。horses = [{ x, z, dx, dz, v }]、cam = カメラの位置 */
  update(dt, horses, cam, quality) {
    this.t += dt;
    const n = Math.min(horses.length, MAX_HORSES), hi = this.horseIn;
    for (let i = 0; i < n; i++) {
      const h = horses[i];
      hi.set([h.x, h.z, h.dx, h.dz, h.v], i * 5);
    }
    f32(0, MAX_HORSES * 5).set(hi);
    // 1 頭・1 秒あたりの粒の数 (ダートのほうが砂が舞う。画質「軽」は 1/3)
    const rate = (this.dirt ? 260 : 150) * (quality === "high" ? 1 : 0.33);
    engine.fx_kick(dt, n, rate);
    this.kickAttr.array.set(f32(1, KICK_N * 3));
    this.kickAttr.needsUpdate = true;

    if (this.t < this.sparkUntil) {
      engine.fx_sparks(dt, this.t);
      this.sparkPos.array.set(f32(2, SPARK_N * 3));
      this.sparkCol.array.set(f32(3, SPARK_N * 4));
      this.sparkPos.needsUpdate = this.sparkCol.needsUpdate = true;
      this.sparks.visible = true;
    } else this.sparks.visible = false;

    if (this.rain.visible) this.rainCenter.value.copy(cam);
  }
}
