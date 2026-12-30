import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDefaultBidTemplateSourceSelections,
  collectAmbiguousBidTemplateChapters,
} from './BidTemplateSourceDialog';

test('多原件选源只列出命中两份以上原件的章节，并保留合法当前来源', () => {
  const chapters = [
    { id: 'a', source: 'x.docx', source_candidates: ['x.docx', 'y.docx'] },
    { id: 'b', source: 'z.docx', source_candidates: ['z.docx'] },
    { id: 'c', source: 'outside.docx', source_candidates: ['m.docx', 'n.docx'] },
    { title: '无 id', source_candidates: ['p.docx', 'q.docx'] },
  ];

  assert.deepEqual(collectAmbiguousBidTemplateChapters(chapters).map((chapter) => chapter.id), ['a', 'c']);
  assert.deepEqual(buildDefaultBidTemplateSourceSelections(chapters), {
    a: 'x.docx',
    c: 'm.docx',
  });
});
