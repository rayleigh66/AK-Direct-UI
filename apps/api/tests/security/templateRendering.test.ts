import { describe, expect, it } from 'vitest';
import {
  TemplateBodyError,
  escapeHtml,
  htmlFragmentToText,
  renderTemplateBody,
  validateTemplateBody,
} from '../../src/fulfillment/templateVars.js';

describe('P26 controlled document templates (injection resistance)', () => {
  it('accepts only the declarative scalar/block syntax', () => {
    expect(validateTemplateBody('<p>Order {{orderNo}}</p>{{#lines}}<tr><td>{{skuCode}}</td><td>{{quantity}}</td></tr>{{/lines}}')).toEqual({ valid: true });
    for (const body of [
      '{{orderNo + 1}}',
      '{{order.total}}',
      '{{orderNo | upper}}',
      '{{{orderNo}}}',
      '{{#unknown}}x{{/unknown}}',
      '{{#lines}}{{skuCode}}', // unclosed block
      '{{#lines}}{{#cartons}}{{cartonNo}}{{/cartons}}{{/lines}}', // nested block
      '{{unknownVariable}}',
      '{{password}}',
      '{{#lines}}{{companyName}}{{/lines}}', // global not visible in block scope
    ]) {
      const res = validateTemplateBody(body);
      expect(res.valid, `expected rejected: ${body}`).toBe(false);
    }
  });

  it('rejects active content in admin-authored template bodies', () => {
    for (const body of [
      '{orderNo}<script>alert(1)</script>',
      '{{orderNo}}<iframe src="https://evil.example"></iframe>',
      '{{orderNo}}<img src=x onerror=alert(1)>',
      '{{orderNo}}<svg onload=alert(1)></svg>',
      '<a href="javascript:alert(1)">x</a>',
      '<style>body{background:url(https://evil.example)}</style>',
      '<form action="https://evil.example"><input name="x"></form>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    ]) {
      expect(validateTemplateBody(body).valid, `expected rejected: ${body}`).toBe(false);
    }
  });

  it('escapes interpolated business values and never re-interprets them as template or markup', () => {
    const body = '<p>{{orderNo}}</p>{{#lines}}<tr><td>{{skuCode}}</td><td>{{quantity}}</td></tr>{{/lines}}';
    const rendered = renderTemplateBody(body, {
      vars: { orderNo: '<img src=x onerror=alert(1)>{{totalUsd}}', totalUsd: '999' },
      blocks: {
        lines: [{ skuCode: '</td><script>alert(2)</script>{{orderNo}}', quantity: 2 }],
        cartons: [],
      },
    });
    expect(rendered.html).toContain('&lt;img src=x onerror=alert(1)&gt;{{totalUsd}}');
    expect(rendered.html).not.toContain('<img');
    expect(rendered.html).not.toContain('<script');
    expect(rendered.html).not.toContain('>999<');
    expect(rendered.html).toContain('&lt;/td&gt;&lt;script&gt;alert(2)&lt;/script&gt;{{orderNo}}');
    // The literal value "{{orderNo}}" inside data is not expanded to the global var.
    expect(rendered.html.match(/&lt;img/g)).toHaveLength(1);
    expect(rendered.usedVariables).toEqual(['orderNo', 'quantity', 'skuCode']);
    // PDF text conversion decodes entities only after stripping markup; the
    // resulting string is inert plain text drawn into the PDF, never HTML.
    expect(rendered.text).toContain('<img src=x onerror=alert(1)>{{totalUsd}}');
    expect(rendered.text).toContain('<script>alert(2)</script>');
    expect(rendered.html).not.toContain('<script>alert(2)</script>');
  });

  it('escapes raw HTML helper output and renders repeated rows deterministically', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    const body = '{{#lines}}{{skuCode}}x{{quantity}};{{/lines}}';
    const ctx = {
      vars: {},
      blocks: { lines: [{ skuCode: 'A', quantity: 1 }, { skuCode: 'B', quantity: 2 }], cartons: [] },
    };
    expect(renderTemplateBody(body, ctx).html).toBe('Ax1;Bx2;');
    // Invalid bodies fail closed at render time too.
    expect(() => renderTemplateBody('<script>x</script>', ctx)).toThrow(TemplateBodyError);
  });

  it('converts sanitized HTML to plain text without executing markup', () => {
    const text = htmlFragmentToText('<p>Hello &lt;script&gt;alert(1)&lt;/script&gt;</p><p>World</p>');
    expect(text).toContain('Hello <script>alert(1)</script>');
    expect(text).toContain('World');
  });
});
