import assert from "node:assert/strict";
import test from "node:test";
import { finishedOnAfterImport, parseVolumes, volumesIncreased } from "../scripts/lib/import-rules.mjs";

test("parses common 持っている巻 forms into volume numbers", () => {
  assert.deepEqual([...parseVolumes("1〜3巻")], [1, 2, 3]);
  assert.deepEqual([...parseVolumes("１～３巻")], [1, 2, 3]);
  assert.deepEqual([...parseVolumes("全5巻")], [1, 2, 3, 4, 5]);
  assert.deepEqual([...parseVolumes("1-2, 5巻")].sort((a, b) => a - b), [1, 2, 5]);
  assert.deepEqual([...parseVolumes("1巻")], [1]);
  assert.equal(parseVolumes(""), null);
  assert.equal(parseVolumes("上巻"), null);
  assert.equal(parseVolumes("第2版"), null);
  assert.equal(parseVolumes(null), null);
  assert.equal(parseVolumes("1〜999999巻"), null);
  assert.deepEqual([...parseVolumes("1-12")].sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.deepEqual([...parseVolumes("20巻")], [20]);
  assert.deepEqual([...parseVolumes("1、2、2.5、3巻")].sort((a, b) => a - b), [1, 2, 2.5, 3]);
  assert.equal(parseVolumes("   "), null);
});

test("volumesIncreased is true only when a new volume appears", () => {
  assert.equal(volumesIncreased("1〜3巻", "1〜4巻"), true);
  assert.equal(volumesIncreased("1〜3巻", "1〜3巻、5巻"), true);
  assert.equal(volumesIncreased("全5巻", "1〜6巻"), true);
  assert.equal(volumesIncreased("1〜3巻", "1〜3巻"), false);
  assert.equal(volumesIncreased("1〜3巻", "全3巻"), false);
  assert.equal(volumesIncreased("1〜3巻", "2〜3巻"), false);
});

test("unreadable text never counts as an increase", () => {
  assert.equal(volumesIncreased("", "1〜3巻"), false);
  assert.equal(volumesIncreased("上巻", "上下巻"), false);
  assert.equal(volumesIncreased("1〜3巻", ""), false);
  assert.equal(volumesIncreased(undefined, "2巻"), false);
});

test("finishedOnAfterImport clears 読了日 only when volumes increased", () => {
  assert.equal(
    finishedOnAfterImport({ previousVolumes: "1〜3巻", nextVolumes: "1〜4巻", finishedOn: "2026-11-01" }),
    null,
  );
  assert.equal(
    finishedOnAfterImport({ previousVolumes: "1〜3巻", nextVolumes: "1〜3巻", finishedOn: "2026-11-01" }),
    "2026-11-01",
  );
  assert.equal(finishedOnAfterImport({ previousVolumes: "1巻", nextVolumes: "1巻", finishedOn: "" }), null);
});
