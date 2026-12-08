import {expect, it} from "vitest";
import {bookSections, type BookSection} from "./relationshipBook";

it("keeps one love chapter with the same three questions in archived and newly generated books", () => {
  const items = ["expression", "partner", "conflict", "attraction", "pace", "habit"]
    .map(question => ({question, text: question, evidence: []}));
  const current: BookSection = {key: "love", title: "个人爱情运势", items: items.slice(3)};
  const archived: BookSection = {...current, items};
  const following: BookSection = {key: "pair", title: "两人合盘配对", items: items.slice(0, 3)};

  for (const love of [archived, current]) {
    expect(bookSections([love, following])).toEqual([current, following]);
  }
});
