import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSectionsResponse, validateRawSectionsPayload } from './bidSectionHelpers';

function validPayload() {
  return {
    sections: [
      {
        title: '一标段',
        includeRanges: [{ startLine: 1, endLine: 2, reason: '一标段范围' }],
        evidence: ['一标段：设备采购'],
      },
      {
        title: '二标段',
        includeRanges: [{ startLine: '3', endLine: '4' }],
        evidence: [],
      },
    ],
  };
}

test('validateRawSectionsPayload 接受合法 sections 载荷与数字字符串行号', () => {
  assert.doesNotThrow(() => validateRawSectionsPayload(validPayload()));
  assert.doesNotThrow(() => validateRawSectionsPayload({ sections: [] }));
});

test('validateRawSectionsPayload 拒绝非对象顶层与缺失 sections 数组', () => {
  const expected = /多标段识别返回结果必须是包含 sections 数组的 JSON 对象/;
  for (const value of [null, undefined, [], 'x', {}, { sections: null }, { sections: {} }]) {
    assert.throws(() => validateRawSectionsPayload(value), expected);
  }
});

test('validateRawSectionsPayload 拒绝非法 section 项与 title/includeRanges/evidence', () => {
  assert.throws(
    () => validateRawSectionsPayload({ sections: [null] }),
    /sections 第 1 项 必须是对象/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [[]] }),
    /sections 第 1 项 必须是对象/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ includeRanges: [{ startLine: 1, endLine: 2 }], evidence: [] }] }),
    /sections 第 1 项 缺少非空字符串 title/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ title: '   ', includeRanges: [{ startLine: 1, endLine: 2 }], evidence: [] }] }),
    /sections 第 1 项 缺少非空字符串 title/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ title: '一标段', evidence: [] }] }),
    /sections 第 1 项 必须包含非空数组 includeRanges/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ title: '一标段', includeRanges: [], evidence: [] }] }),
    /sections 第 1 项 必须包含非空数组 includeRanges/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ title: '一标段', includeRanges: [{ startLine: 1, endLine: 2 }] }] }),
    /sections 第 1 项 必须包含字符串数组 evidence/,
  );
  assert.throws(
    () => validateRawSectionsPayload({ sections: [{ title: '一标段', includeRanges: [{ startLine: 1, endLine: 2 }], evidence: 'x' }] }),
    /sections 第 1 项 必须包含字符串数组 evidence/,
  );
});

test('validateRawSectionsPayload 拒绝非法行号范围', () => {
  const expected = /sections 第 1 项 的 includeRanges 第 1 项必须包含合法整数行号 startLine 与 endLine（endLine >= startLine >= 1）/;
  const cases = [
    [null],
    ['1-2'],
    [{ startLine: 1.5, endLine: 2 }],
    [{ startLine: 0, endLine: 2 }],
    [{ startLine: 3, endLine: 2 }],
    [{ startLine: 1 }],
    [{ startLine: 1, endLine: 0 }],
  ];
  for (const includeRanges of cases) {
    assert.throws(
      () => validateRawSectionsPayload({ sections: [{ title: '一标段', includeRanges, evidence: [] }] }),
      expected,
    );
  }
});

test('normalizeSectionsResponse 保留缺 sections 时的防御性空数组回退', () => {
  assert.deepEqual(normalizeSectionsResponse({}, 10), { sections: [] });
  assert.deepEqual(normalizeSectionsResponse({ sections: 'invalid' }, 10), { sections: [] });
  const normalized = normalizeSectionsResponse(validPayload(), 10);
  assert.equal(normalized.sections.length, 2);
  assert.deepEqual(normalized.sections.map((section) => section.title), ['一标段', '二标段']);
});
