import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { speechSegments, subtreeSpeech } from "../src/explorer.js";

// The engine's SSML for `x + 1` (logifos-rs#265): a mark at every node's
// first word, a break after the operator word, composite nodes silent.
const SSML = "<speak xmlns=\"http://www.w3.org/2001/10/synthesis\" version=\"1.1\" xml:lang=\"en\">"
  + "<mark name=\"n\"/><mark name=\"n/0\"/>x <mark name=\"n/1\"/>plus<break time=\"200ms\"/> <mark name=\"n/2\"/>1</speak>";

describe("the explorer's speech helpers", () => {
  it("reads each node's own words from its mark to the next", () => {
    const segments = speechSegments(SSML);
    assert.deepEqual([...segments], [["n", ""], ["n/0", "x"], ["n/1", "plus"], ["n/2", "1"]]);
  });

  it("joins a node's words with its descendants' in document order", () => {
    const segments = speechSegments(SSML);
    assert.equal(subtreeSpeech(segments, "n"), "x plus 1");
    assert.equal(subtreeSpeech(segments, "n/1"), "plus");
    assert.equal(subtreeSpeech(segments, "n/9"), "");
  });

  it("does not read a path as a prefix of another: n/1 is not under n/10", () => {
    const segments = new Map([["n", ""], ["n/1", "one"], ["n/10", "ten"]]);
    assert.equal(subtreeSpeech(segments, "n/1"), "one");
    assert.equal(subtreeSpeech(segments, "n/10"), "ten");
  });

  it("decodes the entities the desc carries and keeps marks in a path's order", () => {
    const segments = speechSegments("<speak><mark name=\"n\"/><mark name=\"n/0\"/>a&amp;b &#955; &lt;tag&gt; "
      + "<mark name=\"n/0/0\"/>inner<mark name=\"n/1\"/>  two   words  </speak>");
    assert.equal(segments.get("n/0"), "a&b λ <tag>");
    assert.equal(segments.get("n/0/0"), "inner");
    assert.equal(segments.get("n/1"), "two words");
    assert.equal(subtreeSpeech(segments, "n/0"), "a&b λ <tag> inner");
  });

  it("reads nothing from a desc without marks", () => {
    assert.equal(speechSegments("").size, 0);
    assert.equal(speechSegments("<speak>no marks</speak>").size, 0);
    assert.equal(subtreeSpeech(speechSegments(""), "n"), "");
  });
});
