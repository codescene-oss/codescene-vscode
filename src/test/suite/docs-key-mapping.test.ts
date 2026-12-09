import * as assert from 'assert';
import { docsKeyToDisplayName, docsPanelTelemetryProps } from '../../documentation/commands';

suite('docsKeyToDisplayName', () => {
  test('maps known docs keys to display names', () => {
    assert.strictEqual(docsKeyToDisplayName('docs_issues_complex_method'), 'Complex Method');
    assert.strictEqual(docsKeyToDisplayName('docs_issues_deep_nested_complexity'), 'Deep, Nested Complexity');
    assert.strictEqual(
      docsKeyToDisplayName('docs_issues_number_of_functions_in_a_single_module'),
      'Number of Functions in a Single Module'
    );
    assert.strictEqual(docsKeyToDisplayName('docs_issues_brain_class'), 'Brain Class');
    assert.strictEqual(docsKeyToDisplayName('docs_issues_bumpy_road_ahead'), 'Bumpy Road Ahead');
  });

  test('returns unknown keys unchanged', () => {
    assert.strictEqual(docsKeyToDisplayName('docs_issues_unknown_category'), 'docs_issues_unknown_category');
    assert.strictEqual(docsKeyToDisplayName('some_random_key'), 'some_random_key');
  });

  test('handles already-transformed display names by returning them unchanged', () => {
    // If someone passes a display name instead of a key, it should pass through
    assert.strictEqual(docsKeyToDisplayName('Complex Method'), 'Complex Method');
    assert.strictEqual(docsKeyToDisplayName('Deep, Nested Complexity'), 'Deep, Nested Complexity');
  });

  test('every docs key that the code can send has a mapping entry', () => {
    // These are all the keys present in cs-cwf/assets/index.js, which represent
    // all docs that the monitor webview can send via open-docs-for-function.
    const allDocsKeys = [
      'docs_issues_brain_class',
      'docs_issues_brain_method',
      'docs_issues_bumpy_road_ahead',
      'docs_issues_code_duplication',
      'docs_issues_complex_conditional',
      'docs_issues_complex_method',
      'docs_issues_constructor_over_injection',
      'docs_issues_deep_global_nested_complexity',
      'docs_issues_deep_nested_complexity',
      'docs_issues_duplicated_assertion_blocks',
      'docs_issues_duplicated_function_blocks',
      'docs_issues_excess_number_of_function_arguments',
      'docs_issues_file_size_issue',
      'docs_issues_global_conditionals',
      'docs_issues_high_degree_of_code_duplication',
      'docs_issues_large_assertion_blocks',
      'docs_issues_large_embedded_code_block',
      'docs_issues_large_method',
      'docs_issues_lines_of_code_in_a_single_file',
      'docs_issues_lines_of_declarations_in_a_single_file',
      'docs_issues_low_cohesion',
      'docs_issues_missing_arguments_abstractions',
      'docs_issues_modularity_issue',
      'docs_issues_number_of_functions_in_a_single_module',
      'docs_issues_overall_code_complexity',
      'docs_issues_potentially_low_cohesion',
      'docs_issues_primitive_obsession',
      'docs_issues_string_heavy_function_arguments',
    ];

    for (const key of allDocsKeys) {
      const displayName = docsKeyToDisplayName(key);
      // The mapping must return a display name (not the key itself)
      assert.notStrictEqual(displayName, key, `Key ${key} has no mapping (returned itself)`);
      // The display name should not contain underscores (a simple check that it's a proper display name)
      assert.ok(!displayName.includes('_'), `Display name for ${key} still contains underscores: ${displayName}`);
    }
  });
});

suite('docsPanelTelemetryProps', () => {
  test('sends the category it is given', () => {
    assert.deepStrictEqual(docsPanelTelemetryProps('codelens', 'complex-method'), {
      source: 'codelens',
      category: 'complex-method',
    });
  });

  test('always sends a category, even when the caller has none', () => {
    assert.deepStrictEqual(docsPanelTelemetryProps('diagnostic-item', undefined), {
      source: 'diagnostic-item',
      category: 'unknown',
    });
    assert.strictEqual(docsPanelTelemetryProps('action', '').category, 'unknown');
  });
});
