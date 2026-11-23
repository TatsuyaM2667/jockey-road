// テストのときだけ、Cloudflare の "cloudflare:workers" を手元の代役 (cf-stub.mjs) に差し替える
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
