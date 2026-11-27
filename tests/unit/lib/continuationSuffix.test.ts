import { expect, it } from "vitest";
import { continuationSuffix } from "../../../src/lib/continuationSuffix";

it.each([
  ["よくあるパターンのとき、", "よくあるパターンのとき、こうしよう", "こうしよう"],
  ["昨日も、雨が降った。", "雨が降った。雨が降った。今日は晴れた。", "今日は晴れた。"],
  ["昨日も、雨が降った。", "昨日も、雨が降った。", ""],
  ["ピアノを弾いた。", "ピアノを弾いたあと、楽譜を片付けた。", "ピアノを弾いたあと、楽譜を片付けた。"],
])("extracts the continuation of %s", (context, response, expected) => {
  expect(continuationSuffix(context, response)).toBe(expected);
});
