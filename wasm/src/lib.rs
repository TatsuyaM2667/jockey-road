//! ジョッキーロードの計算エンジン (WebAssembly)。
//!
//! 1. レース: 速さ・スタミナ・脚ため・進路・ブロック・追い比べ・スキル・ライバルの作戦・実況のきっかけ。
//!    もとの js/physics.js の式をそのまま移したもの。JS 側 (js/physics.js) は薄い包み紙で、
//!    各馬の状態はこのモジュールのメモリ (f64 の並び) を直接読み書きする。
//! 2. 粒子: 蹄の跳ね上げ・紙吹雪と花火 (雨は GPU のシェーダーだけで降らせるので、ここにはない)。位置を f32 の並びに書き、JS はそれを GPU に渡すだけ。
//!
//! wasm-bindgen は使わず、数値の引数と「メモリ上の位置 (ポインタ)」だけでやり取りする。
//! メモリの並び (下の定数) を変えたら js/physics.js と js/fx.js の同じ定数も合わせること。

use std::f64::consts::PI;

// ---------------------------------------------------------------------------------
// レース
// ---------------------------------------------------------------------------------

const MAX_N: usize = 24;
const HORSE_LEN: f64 = 2.5;
const LANE_STEP: f64 = 1.3;
const TRACK_W: f64 = 24.0;
const LANE_MIN: f64 = 1.0;
const LANE_MAX: f64 = TRACK_W - 1.5;
const MODE_FACTOR: [f64; 3] = [0.975, 1.0, 1.03]; // hold, cruise, push
const DRAIN: [f64; 3] = [0.4, 0.58, 1.0];
const DRAIN_SPURT: f64 = 1.3;
const CHARGE_GAIN: [f64; 3] = [0.016, 0.006, -0.02];
const SPURT_ZONE: f64 = 700.0;
const DRAFT_SAVE: f64 = 0.75;
const WHIP_COST: f64 = 3.0;
const WHIP_TIME: f64 = 1.3;
const WHIPS: f64 = 4.0;
const DUEL_ZONE: f64 = 400.0;

// 走り方
const HOLD: usize = 0;
const PUSH: usize = 2;

// スキル (ビット)。js/physics.js の SKILLS と同じ順番
const SK_SUEASHI: u32 = 1; // 末脚
const SK_KOUI: u32 = 2; // 好位追走
const SK_KONJO: u32 = 4; // 根性
const SK_SENTE: u32 = 8; // 先手必勝
const SK_FUKUTSU: u32 = 16; // 不屈
const SK_DOROKO: u32 = 32; // 道悪巧者

// レースの先頭の並び
const H_T: usize = 0;
const H_DONE: usize = 1;
const H_LEADER: usize = 2;
const H_DIST: usize = 3;
const H_START_S: usize = 4;
const H_N: usize = 5;
const H_NFIN: usize = 6;
const H_ORDER: usize = 7; // ゴール順 (MAX_N 個)
const R0: usize = H_ORDER + MAX_N; // ここから馬ごとの並び
const STRIDE: usize = 32;

// 馬ごとの並び (R0 + i * STRIDE + 下の番号)
const D: usize = 0;
const LANE: usize = 1;
const LANE_T: usize = 2;
const V: usize = 3;
const STA: usize = 4;
const STA_MAX: usize = 5;
const CHARGE: usize = 6;
const WHIPS_LEFT: usize = 7;
const WHIP_T: usize = 8;
const WHIP_CD: usize = 9;
const MODE: usize = 10;
const BLOCKED: usize = 11;
const DRAFTING: usize = 12;
const DUEL: usize = 13;
const TIRED: usize = 14;
const FIN: usize = 15;
const FIN_T: usize = 16;
const START: usize = 17; // 走り出す時刻 (NaN = まだ)
const VC: usize = 18;
const GO_DRAIN: usize = 19;
const SPURT_AT: usize = 20;
const NEXT_THINK: usize = 21;
const WHIP_GAP: usize = 22;
const NEXT_WHIP: usize = 23;
const IS_PLAYER: usize = 24;
const STYLE: usize = 25;
const SPD: usize = 26;
const STA_STAT: usize = 27;
const POW: usize = 28;
const GUTS: usize = 29;
const SKILLS: usize = 30;
const COND: usize = 31;
const DATA_LEN: usize = R0 + MAX_N * STRIDE;

// 実況のきっかけ: [種類, 時刻, index, other/place, reaction] を 1 件として並べる
const EV_W: usize = 5;
const EV_CAP: usize = 256;
const E_GOOD_START: f64 = 1.0;
const E_LATE_START: f64 = 2.0;
const E_START: f64 = 3.0;
const E_SIDE_BLOCKED: f64 = 4.0;
const E_NO_WHIP: f64 = 5.0;
const E_WHIP: f64 = 6.0;
const E_DUEL: f64 = 7.0;
const E_TIRED: f64 = 8.0;
const E_BLOCKED: f64 = 9.0;
const E_FINISH: f64 = 10.0;
const E_LEADER: f64 = 11.0;
const E_FINAL_CORNER: f64 = 12.0;
const E_STRAIGHT: f64 = 13.0;
const E_REMAIN200: f64 = 14.0;
const E_DONE: f64 = 15.0;

/// シード付き乱数 (mulberry32)。JS の seeded と同じ数列
struct Mulberry(u32);
impl Mulberry {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

struct Race {
    data: [f64; DATA_LEN],
    ev: [f64; 1 + EV_CAP * EV_W], // [0] = 件数
    rnd: Mulberry,
    // コースの形 (js/physics.js の Track と同じ値を受け取る)
    s_len: f64,
    r: f64,
    l: f64,
    finish: f64,
    straight_only: bool,
    flag_corner: bool,
    flag_straight: bool,
    flag_r200: bool,
}

impl Race {
    #[inline]
    fn g(&self, i: usize, f: usize) -> f64 {
        self.data[R0 + i * STRIDE + f]
    }
    #[inline]
    fn s(&mut self, i: usize, f: usize, v: f64) {
        self.data[R0 + i * STRIDE + f] = v;
    }
    fn n(&self) -> usize {
        self.data[H_N] as usize
    }
    fn dist(&self) -> f64 {
        self.data[H_DIST]
    }
    fn t(&self) -> f64 {
        self.data[H_T]
    }
    fn has(&self, i: usize, bit: u32) -> bool {
        (self.g(i, SKILLS) as u32) & bit != 0
    }
    fn remaining(&self, i: usize) -> f64 {
        self.dist() - self.g(i, D)
    }
    fn in_final_straight(&self, i: usize) -> bool {
        if self.straight_only {
            self.remaining(i) <= 400.0
        } else {
            self.remaining(i) <= self.finish
        }
    }
    fn in_curve(&self, s: f64) -> bool {
        if self.straight_only {
            return false;
        }
        let s = ((s % self.l) + self.l) % self.l;
        (s >= self.s_len && s < self.s_len + PI * self.r) || s >= 2.0 * self.s_len + PI * self.r
    }
    fn emit(&mut self, kind: f64, index: f64, a: f64, b: f64) {
        let n = self.ev[0] as usize;
        if n >= EV_CAP {
            return;
        }
        let k = 1 + n * EV_W;
        let t = self.t();
        self.ev[k..k + EV_W].copy_from_slice(&[kind, t, index, a, b]);
        self.ev[0] = (n + 1) as f64;
    }
    fn finished(&self, i: usize) -> bool {
        self.g(i, FIN) != 0.0
    }

    /// 横に並んでいる馬がいて、その進路に入れないか
    fn lane_occupied(&self, r: usize, lane: f64, ahead: f64) -> bool {
        let rd = self.g(r, D);
        (0..self.n()).any(|o| {
            o != r
                && !self.finished(o)
                && self.g(o, D) - rd < ahead
                && rd - self.g(o, D) < HORSE_LEN * 1.05
                && (self.g(o, LANE) - lane).abs() < 1.15
        })
    }

    fn whip(&mut self, r: usize) -> bool {
        if self.g(r, WHIPS_LEFT) <= 0.0 || self.g(r, WHIP_CD) > 0.0 || !self.in_final_straight(r) || self.finished(r) {
            return false;
        }
        self.s(r, WHIPS_LEFT, self.g(r, WHIPS_LEFT) - 1.0);
        self.s(r, WHIP_T, WHIP_TIME);
        self.s(r, WHIP_CD, 0.6);
        self.s(r, STA, (self.g(r, STA) - WHIP_COST).max(0.0));
        self.emit(E_WHIP, r as f64, 0.0, 0.0);
        true
    }

    // ライバルの作戦: 脚質ごとに序盤・中盤の走り方を決め、残り spurtAt m から「押す」。直線ではときどきムチ。
    // スタミナが残りの距離に対して足りなくなりそうなら抑える。進路は「なるべく内、詰まっていたら外へ」を 0.4 秒ごとに。
    fn think(&mut self, r: usize) {
        let u = self.g(r, D) / self.dist();
        let rem = self.remaining(r);
        let style = (self.g(r, STYLE) as usize).min(3);
        let spurt_at = self.g(r, SPURT_AT);
        let mut mode = if rem < spurt_at {
            PUSH
        } else if u < 0.25 {
            [2, 1, 0, 0][style]
        } else if u < 0.6 {
            [1, 1, 0, 0][style]
        } else {
            [1, 1, 1, 0][style]
        };
        if rem > spurt_at && self.g(r, STA) / self.g(r, STA_MAX) < (rem / self.dist()) * 0.75 {
            mode = HOLD;
        }
        self.s(r, MODE, mode as f64);

        let t = self.t();
        if t >= self.g(r, NEXT_THINK) {
            self.s(r, NEXT_THINK, t + 0.4);
            let want_faster = self.g(r, BLOCKED) != 0.0 || mode == PUSH;
            let mut best = self.g(r, LANE_T);
            let lane = self.g(r, LANE);
            let mut cand = LANE_MIN;
            while cand <= LANE_MAX {
                if cand > lane + LANE_STEP * 2.2 {
                    break;
                }
                if !self.lane_occupied(r, cand, if want_faster { 7.0 } else { HORSE_LEN * 1.05 }) {
                    best = cand;
                    break;
                }
                cand += LANE_STEP;
            }
            self.s(r, LANE_T, best);
        }
        if self.in_final_straight(r) && self.g(r, WHIPS_LEFT) > 0.0 && t >= self.g(r, NEXT_WHIP) && rem < 420.0 {
            self.s(r, NEXT_WHIP, t + self.g(r, WHIP_GAP));
            self.whip(r);
        }
    }

    fn step(&mut self, dt: f64, in_mode: usize, in_lane: f64, in_whip: bool) {
        self.ev[0] = 0.0;
        if self.data[H_DONE] != 0.0 {
            return;
        }
        self.data[H_T] += dt;
        let t = self.t();
        let n = self.n();
        let dist = self.dist();
        // プレイヤーのスタート: 押した瞬間 (遅くても 1.2 秒で自動で出る)
        if let Some(p) = (0..n).find(|&i| self.g(i, IS_PLAYER) != 0.0) {
            if self.g(p, START).is_nan() && (in_mode == PUSH || t > 1.2) {
                self.s(p, START, t);
                let good = if self.has(p, SK_SENTE) { 0.35 } else { 0.25 };
                let kind = if t < good { E_GOOD_START } else if t > 0.7 { E_LATE_START } else { E_START };
                if kind == E_GOOD_START {
                    self.s(p, V, 5.0);
                }
                self.emit(kind, p as f64, 0.0, t);
            }
        }

        for r in 0..n {
            self.s(r, WHIP_T, (self.g(r, WHIP_T) - dt).max(0.0));
            self.s(r, WHIP_CD, (self.g(r, WHIP_CD) - dt).max(0.0));
            if self.finished(r) {
                let v = self.g(r, V);
                let v = v + (7.0 - v) * (dt * 0.6).min(1.0);
                self.s(r, V, v);
                self.s(r, D, self.g(r, D) + v * dt);
                continue;
            }
            if self.g(r, IS_PLAYER) != 0.0 {
                self.s(r, MODE, in_mode as f64);
                if in_lane != 0.0 {
                    let lt = self.g(r, LANE_T);
                    let want = (lt + in_lane * LANE_STEP).max(LANE_MIN).min(LANE_MAX);
                    if want != lt {
                        if self.lane_occupied(r, want, HORSE_LEN * 1.05) {
                            self.emit(E_SIDE_BLOCKED, r as f64, 0.0, 0.0);
                        } else {
                            self.s(r, LANE_T, want);
                        }
                    }
                }
                if in_whip && !self.whip(r) {
                    self.emit(E_NO_WHIP, r as f64, 0.0, 0.0);
                }
            } else {
                self.think(r);
            }

            let mode = self.g(r, MODE) as usize;
            let rem = self.remaining(r);
            let (spd, pow, guts) = (self.g(r, SPD), self.g(r, POW), self.g(r, GUTS));
            let _ = spd;
            let mut target = self.g(r, VC) * MODE_FACTOR[mode];
            let spurt = mode == PUSH && rem < SPURT_ZONE;
            if spurt {
                target += (0.3 + pow * 0.012) * (0.3 + 1.2 * self.g(r, CHARGE)) * if self.has(r, SK_SUEASHI) { 1.15 } else { 1.0 };
            }
            if self.g(r, WHIP_T) > 0.0 {
                target += 0.9 + guts * 0.008;
            }
            // 追い比べ: 横 1〜3m・前後半馬身以内に並ぶ相手がいたら、根性で伸びる
            let mut duel: Option<usize> = None;
            if self.in_final_straight(r) && rem < DUEL_ZONE && self.g(r, STA) > 0.0 {
                for o in 0..n {
                    if o == r || self.finished(o) {
                        continue;
                    }
                    let side = (self.g(o, LANE) - self.g(r, LANE)).abs();
                    if (self.g(o, D) - self.g(r, D)).abs() < HORSE_LEN * 0.6 && side > 1.0 && side < 3.0 {
                        duel = Some(o);
                        break;
                    }
                }
            }
            if duel.is_some() {
                target += (0.1 + guts * 0.004) * if self.has(r, SK_KONJO) { 1.6 } else { 1.0 };
            }
            if let Some(o) = duel {
                if self.g(r, IS_PLAYER) != 0.0 && self.g(r, DUEL) != o as f64 {
                    self.emit(E_DUEL, r as f64, o as f64, 0.0);
                }
            }
            self.s(r, DUEL, duel.map_or(-1.0, |o| o as f64));
            if self.g(r, STA) <= 0.0 {
                target = self.g(r, VC) * (if self.has(r, SK_FUKUTSU) { 0.9 } else { 0.84 } + guts * 0.0007);
                if self.g(r, TIRED) == 0.0 {
                    self.s(r, TIRED, 1.0);
                    self.emit(E_TIRED, r as f64, 0.0, 0.0);
                }
            }
            // 前が詰まっていたら、前の馬より速くは走れない
            let mut ahead: Option<usize> = None;
            let mut draft = false;
            for o in 0..n {
                if o == r || self.finished(o) {
                    continue;
                }
                let gap = self.g(o, D) - self.g(r, D);
                let side = (self.g(o, LANE) - self.g(r, LANE)).abs();
                if gap > 0.0 && gap < HORSE_LEN * 1.3 && side < 1.1 && ahead.map_or(true, |a| self.g(o, D) < self.g(a, D)) {
                    ahead = Some(o);
                }
                if gap > 0.0 && gap < 6.0 && side < 1.4 {
                    draft = true;
                }
            }
            let was_blocked = self.g(r, BLOCKED) != 0.0;
            let blocked = ahead.map_or(false, |a| target > self.g(a, V));
            self.s(r, BLOCKED, blocked as u8 as f64);
            if blocked {
                target = self.g(ahead.unwrap(), V);
            }
            if blocked && !was_blocked && self.g(r, IS_PLAYER) != 0.0 && rem < SPURT_ZONE {
                self.emit(E_BLOCKED, r as f64, 0.0, 0.0);
            }
            self.s(r, DRAFTING, draft as u8 as f64);
            let start = self.g(r, START);
            if start.is_nan() || t < start {
                target = 0.0;
            }

            let acc = (0.55 + pow * 0.006) * if self.has(r, SK_SENTE) && self.g(r, D) < 200.0 { 1.4 } else { 1.0 };
            let v = self.g(r, V);
            self.s(r, V, v + (target - v) * (dt * acc).min(1.0));
            // 前が詰まって抑えさせられている間は「抑える」と同じだけしか疲れない
            let drain = if blocked { DRAIN[HOLD] } else if spurt { DRAIN_SPURT } else { DRAIN[mode] };
            if !start.is_nan() && t >= start {
                let save = if draft { if self.has(r, SK_KOUI) { 0.62 } else { DRAFT_SAVE } } else { 1.0 };
                self.s(r, STA, (self.g(r, STA) - drain * self.g(r, GO_DRAIN) * save * dt).max(0.0));
            }

            // 脚ため: 中盤に抑えるか風よけにいるとたまり、早く押すと減る
            let u = self.g(r, D) / dist;
            if u > 0.08 && rem > SPURT_ZONE {
                let gain = CHARGE_GAIN[mode] + if draft { if self.has(r, SK_KOUI) { 0.012 } else { 0.008 } } else { 0.0 };
                self.s(r, CHARGE, (self.g(r, CHARGE) + gain * dt).max(0.0).min(1.0));
            }

            // 横の移動 (毎秒 2m まで)。コーナーで外を回ると、そのぶん進みが遅い
            let lane = self.g(r, LANE);
            let dl = self.g(r, LANE_T) - lane;
            let lane = lane + sign(dl) * dl.abs().min(2.0 * dt);
            self.s(r, LANE, lane);
            let s = self.data[H_START_S] + self.g(r, D);
            let curve = if self.in_curve(s) { self.r / (self.r + lane - LANE_MIN) } else { 1.0 };
            let prev = self.g(r, D);
            let d = prev + self.g(r, V) * dt * curve;
            self.s(r, D, d);
            if d >= dist {
                self.s(r, FIN, 1.0);
                self.s(r, FIN_T, t - (dt * (d - dist)) / (d - prev).max(1e-6));
                let nf = self.data[H_NFIN] as usize;
                self.data[H_ORDER + nf] = r as f64;
                self.data[H_NFIN] = (nf + 1) as f64;
                self.emit(E_FINISH, r as f64, (nf + 1) as f64, 0.0);
            }
        }

        // 重なり防止: 横に並んで重なったら、外側の馬 (プレイヤー以外) を外へ
        for a in 0..n {
            for b in 0..n {
                if a == b || self.finished(a) || self.finished(b) {
                    continue;
                }
                if (self.g(a, D) - self.g(b, D)).abs() < HORSE_LEN * 0.95 && (self.g(a, LANE) - self.g(b, LANE)).abs() < 1.0 {
                    let outer = if self.g(a, LANE) >= self.g(b, LANE) { a } else { b };
                    let mover = if self.g(outer, IS_PLAYER) != 0.0 { if outer == a { b } else { a } } else { outer };
                    let dir = if mover == outer { 1.0 } else { -1.0 };
                    let l = (self.g(mover, LANE) + dir * 1.5 * dt).max(LANE_MIN).min(LANE_MAX);
                    self.s(mover, LANE, l);
                    if self.g(mover, IS_PLAYER) == 0.0 {
                        self.s(mover, LANE_T, l);
                    }
                }
            }
        }

        // 実況のきっかけ: 先頭 = ゴールした馬があれば 1 着の馬、なければいちばん前の馬
        let nf = self.data[H_NFIN] as usize;
        let lead = if nf > 0 {
            Some(self.data[H_ORDER] as usize)
        } else {
            let mut best: Option<usize> = None;
            for i in 0..n {
                if best.map_or(true, |b| self.g(i, D) > self.g(b, D)) {
                    best = Some(i);
                }
            }
            best
        };
        if let Some(l) = lead {
            if l as f64 != self.data[H_LEADER] && t > 3.0 {
                self.emit(E_LEADER, l as f64, 0.0, 0.0);
            }
            self.data[H_LEADER] = l as f64;
        }
        let lead_rem = lead.map_or(0.0, |l| self.remaining(l));
        if !self.straight_only && !self.flag_corner && lead_rem < self.finish + PI * self.r * 0.5 && lead_rem > self.finish {
            self.flag_corner = true;
            self.emit(E_FINAL_CORNER, -1.0, 0.0, 0.0);
        }
        if !self.flag_straight && lead.map_or(false, |l| self.in_final_straight(l)) {
            self.flag_straight = true;
            self.emit(E_STRAIGHT, -1.0, 0.0, 0.0);
        }
        if !self.flag_r200 && lead_rem < 200.0 {
            self.flag_r200 = true;
            self.emit(E_REMAIN200, -1.0, 0.0, 0.0);
        }
        if nf == n {
            self.data[H_DONE] = 1.0;
            self.emit(E_DONE, -1.0, 0.0, 0.0);
        }
    }
}

fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        0.0
    }
}

// レースは同時にいくつか持てる (本番のレースとゴースト、乗り替わりの計算など)。番号で呼び分ける
static mut RACES: Vec<Option<Box<Race>>> = Vec::new();

#[allow(static_mut_refs)]
fn races() -> &'static mut Vec<Option<Box<Race>>> {
    // wasm はシングルスレッドなので、ここで同時に触られることはない
    unsafe { &mut RACES }
}
fn race(id: u32) -> &'static mut Race {
    races()[id as usize].as_mut().expect("race id")
}

/// レースを作る (馬の能力はこのあと JS が data に書き、race_init を呼ぶ)
#[no_mangle]
pub extern "C" fn race_new(n: u32, distance: f64, s_len: f64, r: f64, l: f64, finish: f64, straight_only: u32, seed: u32) -> u32 {
    let mut data = [0.0; DATA_LEN];
    data[H_N] = n.min(MAX_N as u32) as f64;
    data[H_DIST] = distance;
    data[H_START_S] = finish - distance;
    data[H_LEADER] = -1.0;
    let rc = Box::new(Race {
        data,
        ev: [0.0; 1 + EV_CAP * EV_W],
        rnd: Mulberry(seed),
        s_len,
        r,
        l,
        finish,
        straight_only: straight_only != 0,
        flag_corner: false,
        flag_straight: false,
        flag_r200: false,
    });
    let list = races();
    if let Some(i) = list.iter().position(|x| x.is_none()) {
        list[i] = Some(rc);
        i as u32
    } else {
        list.push(Some(rc));
        (list.len() - 1) as u32
    }
}

/// 馬の能力 (SPD〜COND・IS_PLAYER・STYLE・SKILLS) が書かれたあとに、走り出す前の状態をそろえる。
/// go_v / go_drain = 馬場状態の倍率、surface_dirt = ダートなら 1
#[no_mangle]
pub extern "C" fn race_init(id: u32, go_v: f64, go_drain: f64, surface_dirt: u32) {
    let rc = race(id);
    let n = rc.n();
    let gap = (TRACK_W - 3.0).min(1.35 * n as f64) / n as f64;
    for i in 0..n {
        let mud = rc.has(i, SK_DOROKO);
        let base = if surface_dirt != 0 { 14.8 } else { 15.3 };
        let vc = (base + rc.g(i, SPD) * 0.022) * rc.g(i, COND) * if mud { go_v.max(1.0) } else { go_v };
        let sta = 70.0 + rc.g(i, STA_STAT) * 0.8;
        let lane = 1.2 + i as f64 * gap;
        for (f, v) in [
            (VC, vc), (D, 0.0), (LANE, lane), (LANE_T, lane), (V, 0.0), (STA, sta), (STA_MAX, sta), (CHARGE, 0.2),
            (WHIPS_LEFT, WHIPS), (WHIP_T, 0.0), (WHIP_CD, 0.0), (MODE, 1.0), (BLOCKED, 0.0), (DRAFTING, 0.0),
            (DUEL, -1.0), (TIRED, 0.0), (FIN, 0.0), (FIN_T, f64::NAN), (GO_DRAIN, if mud { 1.0 } else { go_drain }),
        ] {
            rc.s(i, f, v);
        }
        // プレイヤーは「押す」を押した瞬間に飛び出す。ライバルは 0〜0.3 秒のばらつき (乱数を引く順番は JS 版と同じ)
        if rc.g(i, IS_PLAYER) != 0.0 {
            rc.s(i, START, f64::NAN);
        } else {
            let sd = rc.rnd.next() * 0.3;
            rc.s(i, START, sd);
            let style = (rc.g(i, STYLE) as usize).min(3);
            let spurt = [520.0, 580.0, 660.0, 720.0][style] + (rc.rnd.next() - 0.5) * 160.0;
            let wg = 0.9 + rc.rnd.next() * 1.2;
            rc.s(i, SPURT_AT, spurt);
            rc.s(i, NEXT_THINK, 0.0);
            rc.s(i, WHIP_GAP, wg);
            rc.s(i, NEXT_WHIP, 0.0);
        }
    }
}

#[no_mangle]
pub extern "C" fn race_free(id: u32) {
    if let Some(x) = races().get_mut(id as usize) {
        *x = None;
    }
}

/// 時間を dt 秒進める。mode: 0 抑える / 1 巡航 / 2 押す、lane: -1 / 0 / 1、whip: 1 ならムチ
#[no_mangle]
pub extern "C" fn race_step(id: u32, dt: f64, mode: u32, lane: f64, whip: u32) {
    race(id).step(dt, (mode as usize).min(2), lane, whip != 0);
}

#[no_mangle]
pub extern "C" fn race_data(id: u32) -> *mut f64 {
    race(id).data.as_mut_ptr()
}
#[no_mangle]
pub extern "C" fn race_events(id: u32) -> *mut f64 {
    race(id).ev.as_mut_ptr()
}
/// メモリの並びの確認用 (JS 側の定数と食い違っていないか)
#[no_mangle]
pub extern "C" fn layout(k: u32) -> u32 {
    match k {
        0 => R0 as u32,
        1 => STRIDE as u32,
        2 => EV_W as u32,
        3 => MAX_N as u32,
        _ => 0,
    }
}

// ---------------------------------------------------------------------------------
// 粒子 (見た目だけ。レースの結果には関わらない)
// ---------------------------------------------------------------------------------

/// 速くて軽い乱数 (xorshift32)。見た目用なので Math.random 相当で十分
struct Xor(u32);
impl Xor {
    fn f(&mut self) -> f32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        (x >> 8) as f32 / 16777216.0
    }
    fn s(&mut self) -> f32 {
        self.f() - 0.5
    }
}

pub const KICK_N: usize = 16384; // 蹄の跳ね上げ (砂・芝)
pub const SPARK_N: usize = 12288; // 紙吹雪・花火
const HORSE_IN: usize = MAX_N * 5; // [x, z, 前向き x, 前向き z, 速さ] × 頭数
const HIDE: f32 = -1000.0;

struct Fx {
    rng: Xor,
    // 配列は最初に確保したきり大きさを変えない (JS が位置をそのまま見ているので、動かしてはいけない)
    horses: Vec<f32>,
    kick_pos: Vec<f32>,
    kick_vel: Vec<f32>,
    kick_next: usize,
    kick_acc: Vec<f32>,
    spark_pos: Vec<f32>,
    spark_vel: Vec<f32>,
    spark_col: Vec<f32>, // r, g, b, 透明度
    spark_life: Vec<f32>,
    spark_kind: Vec<u8>, // 0 = 紙吹雪 (ひらひら落ちる), 1 = 花火 (空気抵抗と重力)
    spark_next: usize,
}

static mut FX: Option<Box<Fx>> = None;

#[allow(static_mut_refs)]
fn fx() -> &'static mut Fx {
    unsafe {
        FX.get_or_insert_with(|| {
            let f = Box::new(Fx {
                rng: Xor(0x9e3779b9),
                horses: vec![0.0; HORSE_IN],
                kick_pos: vec![HIDE; KICK_N * 3],
                kick_vel: vec![0.0; KICK_N * 3],
                kick_next: 0,
                kick_acc: vec![0.0; MAX_N],
                spark_pos: vec![HIDE; SPARK_N * 3],
                spark_vel: vec![0.0; SPARK_N * 3],
                spark_col: vec![0.0; SPARK_N * 4],
                spark_life: vec![0.0; SPARK_N],
                spark_kind: vec![0; SPARK_N],
                spark_next: 0,
            });
            f
        })
    }
}

/// JS が粒子の配列を GPU に渡すための場所。0 馬の入力 / 1 跳ね上げ / 2 火花の位置 / 3 火花の色
#[no_mangle]
pub extern "C" fn fx_ptr(k: u32) -> *mut f32 {
    let f = fx();
    match k {
        0 => f.horses.as_mut_ptr(),
        1 => f.kick_pos.as_mut_ptr(),
        2 => f.spark_pos.as_mut_ptr(),
        _ => f.spark_col.as_mut_ptr(),
    }
}
#[no_mangle]
pub extern "C" fn fx_count(k: u32) -> u32 {
    match k {
        1 => KICK_N as u32,
        _ => SPARK_N as u32,
    }
}

/// 跳ね上げを進める。horses (fx_ptr(0)) に nh 頭ぶんの位置・向き・速さを書いてから呼ぶ。
/// rate = 1 頭・1 秒あたりの粒の数 (速さ 16m/秒で最大)。粒は走っている向きの後ろ上へ飛び、重力で落ちる
#[no_mangle]
pub extern "C" fn fx_kick(dt: f32, nh: u32, rate: f32) {
    let f = fx();
    let nh = (nh as usize).min(MAX_N);
    if dt > 0.0 {
        for h in 0..nh {
            let b = h * 5;
            let (x, z, fx_, fz, v) = (f.horses[b], f.horses[b + 1], f.horses[b + 2], f.horses[b + 3], f.horses[b + 4]);
            if v < 8.0 {
                continue;
            }
            f.kick_acc[h] += rate * dt * ((v - 8.0) / 8.0).min(1.0);
            while f.kick_acc[h] >= 1.0 {
                f.kick_acc[h] -= 1.0;
                let i = f.kick_next % KICK_N;
                f.kick_next += 1;
                let side = f.rng.s() * 0.8;
                // 前脚・後脚のどちらかから (前後に少しばらす)
                let back = 0.6 + f.rng.f() * 0.8;
                f.kick_pos[i * 3] = x - fx_ * back + fz * side;
                f.kick_pos[i * 3 + 1] = 0.05;
                f.kick_pos[i * 3 + 2] = z - fz * back - fx_ * side;
                let kick = v * (0.12 + f.rng.f() * 0.25);
                f.kick_vel[i * 3] = fx_ * (v - kick) + f.rng.s() * 1.8;
                f.kick_vel[i * 3 + 1] = 1.2 + f.rng.f() * 3.2;
                f.kick_vel[i * 3 + 2] = fz * (v - kick) + f.rng.s() * 1.8;
            }
        }
    }
    for i in 0..KICK_N {
        let k = i * 3;
        if f.kick_pos[k + 1] < -1.0 {
            continue;
        }
        f.kick_vel[k + 1] -= 9.8 * dt;
        f.kick_pos[k] += f.kick_vel[k] * dt;
        f.kick_pos[k + 1] += f.kick_vel[k + 1] * dt;
        f.kick_pos[k + 2] += f.kick_vel[k + 2] * dt;
        if f.kick_pos[k + 1] < 0.0 {
            f.kick_pos[k + 1] = HIDE; // 地面に落ちたら消す
        }
    }
}

/// 紙吹雪 (kind 0) や花火 (kind 1) を (x, y, z) から count 個出す。hue = 花火の色相 (0〜1、負なら色とりどり)
#[no_mangle]
pub extern "C" fn fx_burst(kind: u32, x: f32, y: f32, z: f32, count: u32, power: f32, hue: f32) {
    let f = fx();
    const PALETTE: [[f32; 3]; 6] = [[0.96, 0.77, 0.26], [0.9, 0.28, 0.3], [0.3, 0.61, 0.91], [0.27, 0.76, 0.48], [1.0, 1.0, 1.0], [0.72, 0.55, 1.0]];
    for _ in 0..count {
        let i = f.spark_next % SPARK_N;
        f.spark_next += 1;
        let k = i * 3;
        let c = if kind == 1 && hue >= 0.0 { hsl(hue + f.rng.s() * 0.06, 1.0, 0.62) } else { PALETTE[(f.rng.f() * 6.0) as usize % 6] };
        if kind == 1 {
            // 球の表面にばらまく (中心からまっすぐ外へ)
            let u = f.rng.f() * 2.0 - 1.0;
            let a = f.rng.f() * std::f32::consts::TAU;
            let s = (1.0 - u * u).sqrt();
            let p = power * (0.85 + f.rng.f() * 0.3);
            f.spark_vel[k..k + 3].copy_from_slice(&[s * a.cos() * p, u * p, s * a.sin() * p]);
            f.spark_pos[k..k + 3].copy_from_slice(&[x, y, z]);
            f.spark_life[i] = 1.0 + f.rng.f() * 0.6;
        } else {
            f.spark_pos[k..k + 3].copy_from_slice(&[x + f.rng.s() * 34.0, y + f.rng.f() * 14.0, z + f.rng.s() * 34.0]);
            f.spark_vel[k..k + 3].copy_from_slice(&[f.rng.s() * 2.0, -1.0 - f.rng.f() * 2.0, f.rng.s() * 2.0]);
            f.spark_life[i] = 4.0 + f.rng.f() * 3.0;
        }
        f.spark_kind[i] = kind as u8;
        // 花火は明るく (JS 側で 2.4 倍してブルームで光らせる)、紙吹雪は普通の明るさに戻す
        let k = if kind == 1 { 1.0 } else { 0.4 };
        f.spark_col[i * 4..i * 4 + 4].copy_from_slice(&[c[0] * k, c[1] * k, c[2] * k, 1.0]);
    }
}

/// 紙吹雪・花火を進める。t = 経過時間 (紙吹雪のひらひらに使う)
#[no_mangle]
pub extern "C" fn fx_sparks(dt: f32, t: f32) {
    let f = fx();
    for i in 0..SPARK_N {
        let k = i * 3;
        if f.spark_pos[k + 1] <= HIDE {
            continue;
        }
        f.spark_life[i] -= dt;
        if f.spark_life[i] <= 0.0 || f.spark_pos[k + 1] < 0.0 {
            f.spark_pos[k + 1] = HIDE;
            f.spark_col[i * 4 + 3] = 0.0;
            continue;
        }
        if f.spark_kind[i] == 1 {
            let drag = (1.0 - 1.6 * dt).max(0.0);
            f.spark_vel[k] *= drag;
            f.spark_vel[k + 1] = f.spark_vel[k + 1] * drag - 4.0 * dt;
            f.spark_vel[k + 2] *= drag;
            // 燃え尽きる前にちらちら瞬く
            let life = f.spark_life[i];
            f.spark_col[i * 4 + 3] = life.min(1.0) * if life < 0.5 { 0.5 + 0.5 * ((t * 40.0 + i as f32).sin()) } else { 1.0 };
        } else {
            let w = t * 3.0 + i as f32 * 0.37;
            f.spark_vel[k] += w.sin() * 3.0 * dt;
            f.spark_vel[k + 2] += w.cos() * 3.0 * dt;
            f.spark_vel[k + 1] = f.spark_vel[k + 1] * (1.0 - dt) - 1.6 * dt;
            f.spark_col[i * 4 + 3] = f.spark_life[i].min(1.0) * (0.6 + 0.4 * (w * 2.0).sin().abs());
        }
        f.spark_pos[k] += f.spark_vel[k] * dt;
        f.spark_pos[k + 1] += f.spark_vel[k + 1] * dt;
        f.spark_pos[k + 2] += f.spark_vel[k + 2] * dt;
    }
}

/// 粒子をすべて消す (レースを作り直すとき)
#[no_mangle]
pub extern "C" fn fx_clear() {
    let f = fx();
    f.kick_pos.iter_mut().skip(1).step_by(3).for_each(|y| *y = HIDE);
    f.spark_pos.iter_mut().skip(1).step_by(3).for_each(|y| *y = HIDE);
    f.spark_col.iter_mut().skip(3).step_by(4).for_each(|a| *a = 0.0);
}

fn hsl(h: f32, s: f32, l: f32) -> [f32; 3] {
    let h = h.rem_euclid(1.0);
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let ch = |t: f32| {
        let t = t.rem_euclid(1.0);
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    [ch(h + 1.0 / 3.0), ch(h), ch(h - 1.0 / 3.0)]
}
