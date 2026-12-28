/* Copyright 2021 Mozilla Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Modified in aukpdf.js, a fork of PDF.js: see README.md.

import { AnnotationEditorType, bytesToString } from "../../src/shared/util.js";
import {
  assemblePdf,
  buildGetDocumentParams,
  buildSinglePagePdf,
  streamObject,
} from "./test_utils.js";
import { getDocument } from "../../src/display/api.js";

function equalTrees(rootA, rootB) {
  function walk(a, b) {
    expect(a.role).toEqual(b.role);
    expect(a.lang).toEqual(b.lang);
    expect(a.type).toEqual(b.type);
    expect(a.mathML).toEqual(b.mathML);
    expect("children" in a).toEqual("children" in b);
    if (!a.children) {
      return;
    }
    expect(a.children.length).toEqual(b.children.length);
    for (let i = 0; i < rootA.children.length; i++) {
      walk(a.children[i], b.children[i]);
    }
  }
  return walk(rootA, rootB);
}

// A page with a tagged text (8R), and a stamp (6R) tagged as a figure (9R).
function buildTaggedPdf({
  parentTree = "<< /Nums [0 [8 0 R] 1 9 0 R] >>",
  nextKey = 2,
  rootKids = "/K [8 0 R 9 0 R]",
  rootEntries = "",
  structParent = 1,
  objects = [],
} = {}) {
  return assemblePdf(
    [
      "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 7 0 R " +
        "/MarkInfo << /Marked true >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] " +
        "/StructParents 0 /Resources << /Font << /F1 4 0 R >> >> " +
        "/Contents 5 0 R /Annots [6 0 R] >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      streamObject(
        "/P <</MCID 0>> BDC BT /F1 10 Tf 10 100 Td (Text) Tj ET EMC"
      ),
      "<< /Type /Annot /Subtype /Stamp /F 4 /Rect [10 10 20 20] " +
        `/StructParent ${structParent} /AP << /N 10 0 R >> >>`,
      `<< /Type /StructTreeRoot ${rootKids} /ParentTree ${parentTree} ` +
        `/ParentTreeNextKey ${nextKey} ${rootEntries} >>`,
      "<< /Type /StructElem /S /P /P 7 0 R /Pg 3 0 R /K 0 >>",
      "<< /Type /StructElem /S /Figure /Alt (Old alt) /P 7 0 R /Pg 3 0 R " +
        "/K << /Type /OBJR /Obj 6 0 R >> >>",
      streamObject(
        "0 0 10 10 re f",
        "/Type /XObject /Subtype /Form /BBox [0 0 10 10]"
      ),
      ...objects,
    ].map((object, i) => `${i + 1} 0 obj\n${object}\nendobj\n`)
  );
}

const editedStamp = (alt, structParent) => ({
  annotationType: AnnotationEditorType.STAMP,
  pageIndex: 0,
  rect: [10, 10, 20, 20],
  rotation: 0,
  isSvg: false,
  structTreeParentId: null,
  accessibilityData: { type: "Figure", alt, structParent },
  id: "6R",
});

const newNote = alt => ({
  annotationType: AnnotationEditorType.FREETEXT,
  pageIndex: 0,
  rect: [10, 40, 80, 55],
  rotation: 0,
  fontSize: 10,
  color: [0, 0, 0],
  value: alt,
  structTreeParentId: null,
  accessibilityData: { type: "Note", alt },
});

async function saveEditor(data, editor, options) {
  const loadingTask = getDocument({ data });
  const pdfDoc = await loadingTask.promise;
  pdfDoc.annotationStorage.setValue("pdfjs_internal_editor_0", editor);
  const saved = await pdfDoc.saveDocument(options);
  await loadingTask.destroy();
  return saved;
}

async function getTree(data) {
  const loadingTask = getDocument({ data });
  const pdfDoc = await loadingTask.promise;
  const tree = await (await pdfDoc.getPage(1)).getStructTree();
  await loadingTask.destroy();
  return tree;
}

const getAlts = async data =>
  (await getTree(data)).children.map(({ role, alt }) => [role, alt]);

describe("struct tree", function () {
  describe("getStructTree", function () {
    it("parses basic structure", async function () {
      const filename = "structure_simple.pdf";
      const params = buildGetDocumentParams(filename);
      const loadingTask = getDocument(params);
      const doc = await loadingTask.promise;
      const page = await doc.getPage(1);
      const struct = await page.getStructTree();
      equalTrees(
        {
          role: "Root",
          children: [
            {
              role: "Document",
              lang: "en-US",
              children: [
                {
                  role: "H1",
                  children: [
                    { role: "NonStruct", children: [{ type: "content" }] },
                  ],
                },
                {
                  role: "P",
                  children: [
                    { role: "NonStruct", children: [{ type: "content" }] },
                  ],
                },
                {
                  role: "H2",
                  children: [
                    { role: "NonStruct", children: [{ type: "content" }] },
                  ],
                },
                {
                  role: "P",
                  children: [
                    { role: "NonStruct", children: [{ type: "content" }] },
                  ],
                },
              ],
            },
          ],
        },
        struct
      );
      await loadingTask.destroy();
    });

    it("parses structure with marked content reference", async function () {
      const filename = "issue6782.pdf";
      const params = buildGetDocumentParams(filename);
      const loadingTask = getDocument(params);
      const doc = await loadingTask.promise;
      const page = await doc.getPage(1);
      const struct = await page.getStructTree();
      equalTrees(
        {
          role: "Root",
          children: [
            {
              role: "Part",
              children: [
                { role: "P", children: Array(27).fill({ type: "content" }) },
              ],
            },
          ],
        },
        struct
      );
      await loadingTask.destroy();
    });
  });

  it("parses table cell spans from attribute arrays (issue 18090)", async function () {
    // In this fixture, table and layout attribute dictionaries are separate
    // indirect objects referenced from the cells' `A` arrays.
    const filename = "issue13132.pdf";
    const params = buildGetDocumentParams(filename);
    const loadingTask = getDocument(params);
    const doc = await loadingTask.promise;
    const spans = [];

    function collect(node, pageNumber) {
      if (node.rowSpan || node.colSpan) {
        spans.push(
          `${pageNumber}:${node.role}:${node.rowSpan ?? 1}x${node.colSpan ?? 1}`
        );
      }
      for (const kid of node.children || []) {
        collect(kid, pageNumber);
      }
    }

    for (const pageNumber of [1, 4]) {
      const page = await doc.getPage(pageNumber);
      collect(await page.getStructTree(), pageNumber);
    }
    expect(spans).toEqual([
      "1:TD:1x5",
      "1:TD:1x5",
      "1:TH:1x3",
      "1:TH:1x4",
      "4:TD:1x2",
      "4:TH:3x1",
      "4:TD:2x1",
    ]);

    await loadingTask.destroy();
  });

  it("parses structure with a figure and its bounding box", async function () {
    const filename = "bug1708040.pdf";
    const params = buildGetDocumentParams(filename);
    const loadingTask = getDocument(params);
    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    const struct = await page.getStructTree();
    equalTrees(
      {
        children: [
          {
            role: "Document",
            children: [
              {
                role: "Sect",
                children: [
                  {
                    role: "P",
                    children: [{ type: "content", id: "p21R_mc0" }],
                    lang: "EN-US",
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p21R_mc1" }],
                    lang: "EN-US",
                  },
                  {
                    role: "Figure",
                    children: [{ type: "content", id: "p21R_mc2" }],
                    alt: "A logo of a fox and a globe\u0000",
                    bbox: [72, 287.782, 456, 695.032],
                  },
                ],
              },
            ],
          },
        ],
        role: "Root",
      },
      struct
    );
    await loadingTask.destroy();
  });

  it("parses structure with some MathML in AF dictionary", async function () {
    const filename = "bug1937438_af_from_latex.pdf";
    const params = buildGetDocumentParams(filename);
    const loadingTask = getDocument(params);
    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    const struct = await page.getStructTree();
    equalTrees(
      {
        children: [
          {
            role: "Document",
            children: [
              {
                role: "Part",
                children: [
                  {
                    role: "P",
                    children: [
                      {
                        role: "P",
                        children: [{ type: "content", id: "p58R_mc0" }],
                      },
                    ],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p58R_mc1" }],
                  },
                  {
                    role: "P",
                    children: [{ type: "content", id: "p58R_mc2" }],
                  },
                ],
              },
              {
                role: "Sect",
                children: [
                  {
                    role: "H1",
                    children: [
                      {
                        role: "Lbl",
                        children: [{ type: "content", id: "p58R_mc3" }],
                      },
                      { type: "content", id: "p58R_mc4" },
                    ],
                  },
                  {
                    role: "Part",
                    children: [
                      {
                        role: "P",
                        children: [
                          { type: "content", id: "p58R_mc5" },
                          {
                            role: "Formula",
                            children: [{ type: "content", id: "p58R_mc6" }],
                            mathML: "<math> <mi>x</mi> </math>",
                          },
                          { type: "content", id: "p58R_mc7" },
                          {
                            role: "Formula",
                            children: [{ type: "content", id: "p58R_mc8" }],
                            mathML: "<math> <mi>y</mi> </math>",
                          },
                          { type: "content", id: "p58R_mc9" },
                          {
                            role: "Formula",
                            children: [{ type: "content", id: "p58R_mc10" }],
                            mathML:
                              "<math> <mi>x</mi> <mo>&gt;</mo> <mi>y</mi> </math>",
                          },
                          { type: "content", id: "p58R_mc11" },
                        ],
                      },
                    ],
                  },
                  {
                    role: "Part",
                    children: [
                      {
                        role: "P",
                        children: [{ type: "content", id: "p58R_mc12" }],
                      },
                      {
                        role: "Formula",
                        children: [{ type: "content", id: "p58R_mc13" }],
                        mathML:
                          '<math> <msqrt><msup><mi>x</mi><mn>2</mn></msup></msqrt> <mo>=</mo> <mrow intent="absolute-value($x)"><mo>|</mo><mi arg="x">x</mi><mo>|</mo></mrow> </math>',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        role: "Root",
      },
      struct
    );
    await loadingTask.destroy();
  });

  it("parses structure with some MathML in MS Office specific entry", async function () {
    const filename = "bug1937438_from_word.pdf";
    const params = buildGetDocumentParams(filename);
    const loadingTask = getDocument(params);
    const doc = await loadingTask.promise;
    const page = await doc.getPage(1);
    const struct = await page.getStructTree();
    equalTrees(
      {
        children: [
          {
            role: "Document",
            children: [
              {
                role: "P",
                children: [
                  { type: "content", id: "p3R_mc0" },
                  {
                    role: "Formula",
                    children: [{ type: "content", id: "p3R_mc1" }],
                    alt: "pi",
                    mathML: '<math display="block"><mi>&#x1D70B;</mi></math>',
                  },
                  { type: "content", id: "p3R_mc2" },
                ],
              },
              {
                role: "Formula",
                children: [{ type: "content", id: "p3R_mc3" }],
                alt: "6 sum from n equals 1 to infinity of 1 over n squared , equals pi squared",
                mathML:
                  '<math display="block"><mn>6</mn><mrow><munderover><mo stretchy="false">&#x2211;</mo><mrow><mi>n</mi><mo>=</mo><mn>1</mn></mrow><mo>&#x221E;</mo></munderover><mfrac><mn>1</mn><msup><mrow><mi>n</mi></mrow><mn>2</mn></msup></mfrac></mrow><mo>=</mo><msup><mrow><mi>&#x1D70B;</mi></mrow><mn>2</mn></msup></math>',
              },
              { role: "P", children: [{ type: "content", id: "p3R_mc4" }] },
              { role: "P", children: [{ type: "content", id: "p3R_mc5" }] },
            ],
          },
        ],
        role: "Root",
      },
      struct
    );
    await loadingTask.destroy();
  });

  it("should collect all list and table items in StructTree", async function () {
    const findNodes = (node, check) => {
      const results = [];
      if (check(node)) {
        results.push(node);
      }
      if (node.children) {
        for (const child of node.children) {
          results.push(...findNodes(child, check));
        }
      }
      return results;
    };
    const loadingTask = getDocument(buildGetDocumentParams("issue20324.pdf"));

    const pdfDoc = await loadingTask.promise;
    const page = await pdfDoc.getPage(1);
    const tree = await page.getStructTree({});
    const cells = findNodes(tree, node => node.role === "TD");
    expect(cells.length).toEqual(4);

    const listItems = findNodes(tree, node => node.role === "LI");
    expect(listItems.length).toEqual(4);

    await loadingTask.destroy();
  });

  it("parses structure without a ParentTree", async function () {
    const loadingTask = getDocument(
      buildGetDocumentParams("structure_no_parent_tree.pdf")
    );
    const pdfDoc = await loadingTask.promise;

    const tree1 = await (await pdfDoc.getPage(1)).getStructTree();
    expect(tree1).toEqual({
      role: "Root",
      children: [
        {
          role: "Document",
          children: [
            {
              role: "P",
              children: [{ type: "content", id: "p3R_mc0" }],
            },
            {
              role: "Table",
              children: [
                {
                  role: "TR",
                  children: [
                    {
                      role: "TD",
                      children: [{ type: "content", id: "p3R_mc1" }],
                    },
                    { role: "TD", children: [] },
                  ],
                },
              ],
            },
            {
              role: "P",
              children: [{ type: "content", id: "p3R_mc2" }],
            },
          ],
        },
      ],
    });

    const tree2 = await (await pdfDoc.getPage(2)).getStructTree();
    expect(tree2).toEqual({
      role: "Root",
      children: [
        {
          role: "Document",
          children: [
            {
              role: "P",
              children: [{ type: "content", id: "p4R_mc2" }],
            },
            {
              role: "H1",
              children: [{ type: "content", id: "p4R_mc0" }],
            },
            {
              role: "Link",
              children: [
                { type: "annotation", id: "pdfjs_internal_id_20R" },
                { type: "content", id: "p4R_mc1" },
              ],
            },
          ],
        },
      ],
    });

    await loadingTask.destroy();
  });

  it("adds an annotation after saving the edited alt text of another one", async function () {
    let data = await saveEditor(buildTaggedPdf(), editedStamp("New alt", 1));
    expect(bytesToString(data)).not.toContain("/ParentTreeNextKey 0");

    data = await saveEditor(data, newNote("A note"));
    expect(await getAlts(data)).toEqual([
      ["P", undefined],
      ["Figure", "New alt"],
      ["Note", "A note"],
    ]);
  });

  it("adds an annotation when the next key of the parent tree is too small", async function () {
    const data = await saveEditor(
      buildTaggedPdf({ nextKey: 0 }),
      newNote("A note")
    );
    expect(await getAlts(data)).toEqual([
      ["P", undefined],
      ["Figure", "Old alt"],
      ["Note", "A note"],
    ]);
  });

  it("adds an annotation when the next key of the parent tree is missing", async function () {
    const data = await saveEditor(
      buildTaggedPdf({ nextKey: null }),
      newNote("A note")
    );
    expect(await getAlts(data)).toEqual([
      ["P", undefined],
      ["Figure", "Old alt"],
      ["Note", "A note"],
    ]);
  });

  it("edits the alt text of an annotation missing from the parent tree", async function () {
    const data = await saveEditor(
      buildTaggedPdf({
        parentTree: "<< /Nums [0 [8 0 R]] >>",
        rootKids: "/K [8 0 R]",
        structParent: 5,
      }),
      editedStamp("New alt", 5)
    );
    expect(bytesToString(data)).not.toContain("NaN");
    expect(await getAlts(data)).toEqual([
      ["P", undefined],
      ["Figure", "New alt"],
    ]);
  });

  it("adds an annotation when the parent tree has kids", async function () {
    const data = await saveEditor(
      buildTaggedPdf({
        parentTree: "<< /Kids [11 0 R 12 0 R] >>",
        objects: [
          "<< /Limits [0 0] /Nums [0 [8 0 R]] >>",
          "<< /Limits [1 1] /Nums [1 9 0 R] >>",
        ],
      }),
      newNote("A note")
    );
    expect(await getAlts(data)).toEqual([
      ["P", undefined],
      ["Figure", "Old alt"],
      ["Note", "A note"],
    ]);
  });

  it("adds an annotation, and flattens it, when /Nums is indirect", async function () {
    const data = await saveEditor(
      buildTaggedPdf({
        parentTree: "<< /Nums 11 0 R >>",
        objects: ["[0 [8 0 R] 1 9 0 R]"],
      }),
      newNote("A note"),
      { flatten: true }
    );
    expect(await getTree(data)).toEqual({
      role: "Root",
      children: [
        { role: "P", children: [{ type: "content", id: "p3R_mc0" }] },
        {
          role: "Figure",
          alt: "Old alt",
          children: [{ type: "content", id: "p3R_mc1" }],
        },
        {
          role: "Note",
          alt: "A note",
          children: [{ type: "content", id: "p3R_mc2" }],
        },
      ],
    });
  });

  it("adds an annotation when the root has no kids", async function () {
    const data = await saveEditor(
      buildTaggedPdf({ rootKids: "" }),
      newNote("A note")
    );
    expect(bytesToString(data)).toMatch(/\n\[\d+ 0 R\]\nendobj/);
    expect(await getAlts(data)).toEqual([["Note", "A note"]]);
  });

  it("ignores the unreadable elements of the structure tree", async function () {
    // 11 1 R has the wrong generation, so fetching it throws.
    const parentTrees = {
      "ParentTree entry": "/ParentTree << /Nums [0 [8 0 R 11 1 R] 1 9 0 R] >>",
      "annotation entry": "/ParentTree << /Nums [0 [8 0 R 9 0 R] 1 11 1 R] >>",
      "no ParentTree": "",
    };
    for (const [name, parentTree] of Object.entries(parentTrees)) {
      const tree = await getTree(
        buildSinglePagePdf(
          "/MediaBox [0 0 200 200] /StructParents 0 /Annots [6 0 R]",
          [
            "<< >>",
            "<< >>",
            "<< /Type /Annot /Subtype /Stamp /Rect [10 10 20 20] " +
              "/StructParent 1 >>",
            `<< /Type /StructTreeRoot /K [11 1 R 8 0 R 9 0 R] ${parentTree} >>`,
            "<< /Type /StructElem /S /P /P 7 0 R /Pg 3 0 R /K [11 1 R 0] >>",
            "<< /Type /StructElem /S /P /P 7 0 R /Pg 3 0 R /K 1 >>",
            "<< >>",
            "<< >>",
          ],
          "/StructTreeRoot 7 0 R"
        )
      );
      expect(tree)
        .withContext(name)
        .toEqual({
          role: "Root",
          children: [
            { role: "P", children: [{ type: "content", id: "p3R_mc0" }] },
            { role: "P", children: [{ type: "content", id: "p3R_mc1" }] },
          ],
        });
    }
  });

  it("parses an element listed twice in its parent only once", async function () {
    const levels = 12;
    const objects = Array.from(
      { length: levels },
      (_, i) =>
        `<< /Type /StructElem /S /Div /P ${i ? i + 5 : 4} 0 R /Pg 3 0 R ` +
        `/K ${i === levels - 1 ? 0 : `[${i + 7} 0 R ${i + 7} 0 R]`} >>`
    );
    const tree = await getTree(
      buildSinglePagePdf(
        "/MediaBox [0 0 200 200] /StructParents 0",
        [
          "<< /Type /StructTreeRoot /K 6 0 R /ParentTree 5 0 R >>",
          `<< /Nums [0 [${levels + 5} 0 R]] >>`,
          ...objects,
        ],
        "/StructTreeRoot 4 0 R"
      )
    );
    let node = tree,
      depth = 0;
    while (node.children) {
      expect(node.children.length).toEqual(1);
      node = node.children[0];
      depth++;
    }
    expect(node.id).toEqual("p3R_mc0");
    expect(depth).toEqual(levels + 1);
  });

  it("follows the chained role mappings", async function () {
    for (const [roleMap, role] of [
      ["/Figure /MyFig /MyFig /Formula", "Formula"],
      ["/Figure /Figure", "Figure"],
      ["/Figure /MyFig /MyFig /Figure", "MyFig"],
    ]) {
      const { children } = await getTree(
        buildTaggedPdf({ rootEntries: `/RoleMap << ${roleMap} >>` })
      );
      expect(children[1].role).withContext(roleMap).toEqual(role);
    }
  });

  it("parses form-local MCIDs with shared resources", async function () {
    const loadingTask = getDocument(
      buildGetDocumentParams("structure_form_xobject_mcid.pdf")
    );
    const pdfDoc = await loadingTask.promise;

    // The pages share resources. The second page's MCR also overrides /Pg.
    for (const [pageNumber, children] of [
      [
        1,
        [
          {
            role: "P",
            children: [{ type: "content", id: "p3R_x10R_mc0" }],
          },
          {
            role: "H1",
            children: [{ type: "content", id: "p3R_x11R_mc0" }],
          },
        ],
      ],
      [
        2,
        [
          {
            role: "H1",
            alt: "Page two",
            children: [{ type: "content", id: "p13R_x16R_mc0" }],
          },
        ],
      ],
    ]) {
      const page = await pdfDoc.getPage(pageNumber);
      expect(await page.getStructTree()).toEqual({
        role: "Root",
        children: [{ role: "Document", children }],
      });
      const { items } = await page.getTextContent();
      expect(
        items
          .filter(item => item.type === "beginMarkedContentProps")
          .map(item => item.id)
      ).toEqual(children.flatMap(child => child.children.map(({ id }) => id)));
    }

    await loadingTask.destroy();
  });

  it("preserves annotation order beside form content after saving", async function () {
    let loadingTask = getDocument(
      buildGetDocumentParams("structure_form_xobject_mcid.pdf")
    );
    let pdfDoc = await loadingTask.promise;
    const tree = await (await pdfDoc.getPage(1)).getStructTree();
    const contentNodes = tree.children[0].children;
    const notes = ["First note", "Second note"];

    for (const [index, text] of notes.entries()) {
      pdfDoc.annotationStorage.setValue(`pdfjs_internal_editor_${index}`, {
        annotationType: AnnotationEditorType.FREETEXT,
        pageIndex: 0,
        rect: [10, 20 * index, 80, 20 * index + 15],
        rotation: 0,
        fontSize: 10,
        color: [0, 0, 0],
        value: text,
        structTreeParentId: contentNodes[index].children[0].id,
        accessibilityData: { type: "Note", alt: text },
      });
    }

    const data = await pdfDoc.saveDocument();
    await loadingTask.destroy();
    loadingTask = getDocument({ data });
    pdfDoc = await loadingTask.promise;
    const page = await pdfDoc.getPage(1);
    const annotationIds = new Map(
      (await page.getAnnotations()).map(({ id, contentsObj }) => [
        contentsObj.str,
        `pdfjs_internal_id_${id}`,
      ])
    );
    expect(await page.getStructTree()).toEqual({
      role: "Root",
      children: [
        {
          role: "Document",
          children: [
            contentNodes[0],
            {
              role: "Note",
              alt: "First note",
              children: [
                { type: "annotation", id: annotationIds.get("First note") },
              ],
            },
            contentNodes[1],
            {
              role: "Note",
              alt: "Second note",
              children: [
                { type: "annotation", id: annotationIds.get("Second note") },
              ],
            },
          ],
        },
      ],
    });

    await loadingTask.destroy();
  });
});
