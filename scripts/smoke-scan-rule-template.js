const {
  buildScanRuleTemplate,
  normalizeScanRules,
  parseScanRuleTemplate
} = require('../out/main/scan-rules');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function main() {
  const rules = normalizeScanRules({
    enabled: true,
    defaultProfile: {
      id: '__default__',
      name: '系统默认',
      action: 'scan',
      scope: 'all',
      direction: 'vertical-rtl',
      regions: []
    },
    profiles: [
      {
        id: 'profile-a',
        name: '正文双栏',
        action: 'scan',
        scope: 'range',
        ranges: '1-10,20',
        color: '#0f6cbd',
        direction: 'vertical-rtl',
        regions: [
          { id: 'right', type: 'include', x: 0.55, y: 0.1, width: 0.35, height: 0.8, direction: 'vertical-rtl', layer: 2 },
          { id: 'note', type: 'exclude', x: 0.1, y: 0.1, width: 0.1, height: 0.1, layer: 3 }
        ]
      }
    ]
  });
  const template = buildScanRuleTemplate(rules);
  const serialized = JSON.stringify(template);
  const parsed = parseScanRuleTemplate(JSON.parse(serialized));
  const normalized = normalizeScanRules(parsed);

  assert(template.format === 'scrutario.rules', 'template format missing');
  assert(template.version === 1, 'template version mismatch');
  assert(normalized.defaultProfile.id === '__default__', 'default profile not retained');
  assert(normalized.profiles.length === 1, 'user profile count changed');
  assert(normalized.profiles[0].regions.length === 2, 'regions were not retained');
  assert(normalized.profiles[0].regions.some((region) => region.type === 'exclude'), 'exclude region missing');
  assert(parseScanRuleTemplate(rules).profiles.length === 1, 'legacy raw rule import failed');

  let unsupported = false;
  try {
    parseScanRuleTemplate({ format: 'scrutario.rules', version: 999, scanRules: {} });
  } catch {
    unsupported = true;
  }
  assert(unsupported, 'unsupported template version should fail');
  console.log(JSON.stringify({ ok: true, profiles: normalized.profiles.length, regions: normalized.profiles[0].regions.length }));
}

main();
