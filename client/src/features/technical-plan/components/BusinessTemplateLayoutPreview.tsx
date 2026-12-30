// 商务模板版式预览（Web）：根据 read-template-layout 产出的段落 / 表格 / 字段控件版式，
// 按原顺序只读渲染，并在字段位置填入当前草稿值（未填写的字段显示占位名）。
// 字段编辑仍在 BusinessTemplateFieldsDialog 的表单视图中进行。
import type { CSSProperties, ReactNode } from 'react';
import type {
  BidTemplateFieldDefinition,
  BidTemplateLayout,
  BidTemplateLayoutBlock,
  BidTemplateLayoutCell,
  BidTemplateLayoutSegment,
} from '../../../shared/api/technical-plan';

export interface TemplateLayoutFieldDraft {
  text: string;
  selected: string[];
  option: string;
  image: string;
}

interface BusinessTemplateLayoutPreviewProps {
  layout: BidTemplateLayout;
  fields: BidTemplateFieldDefinition[];
  drafts: Record<string, TemplateLayoutFieldDraft>;
}

function isEmptyParagraph(block: BidTemplateLayoutBlock) {
  return block.type === 'paragraph' && !block.segments?.length && !block.label;
}

function fieldKindOf(field: BidTemplateFieldDefinition): 'text' | 'choice' | 'select' | 'attachment' | 'table' {
  const kind = String(field.kind || 'text');
  if (kind === 'choice' || kind === 'select' || kind === 'attachment' || kind === 'table') return kind;
  return 'text';
}

export default function BusinessTemplateLayoutPreview({ layout, fields, drafts }: BusinessTemplateLayoutPreviewProps) {
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const baseSize = layout.base_size > 0 ? layout.base_size : 10;

  const paragraphStyle = (block: BidTemplateLayoutBlock): CSSProperties | undefined => {
    const style: CSSProperties = {};
    if (block.align) style.textAlign = block.align;
    if (block.indent?.first_line) style.textIndent = `${block.indent.first_line}em`;
    if (block.indent?.left) style.marginLeft = `${Math.max(0, block.indent.left)}em`;
    if (block.size) style.fontSize = `${Math.min(2, Math.max(0.75, block.size / baseSize))}em`;
    return Object.keys(style).length ? style : undefined;
  };

  const renderField = (fieldId: string, variant: 'inline' | 'cell' | 'block', key?: number) => {
    const field = fieldsById.get(fieldId);
    if (!field) {
      return (
        <span key={key} className={`business-template-preview-field is-${variant} is-missing`}>
          〔{fieldId}〕
        </span>
      );
    }
    const draft = drafts[fieldId] || { text: '', selected: [], option: '', image: '' };
    const kind = fieldKindOf(field);
    let value = '';
    if (field.signature) value = '线下签章';
    else if (kind === 'choice') value = draft.selected.join('、');
    else if (kind === 'select') value = draft.option;
    else if (kind === 'attachment') value = draft.image;
    else value = draft.text.trim();
    return (
      <span
        key={key}
        className={`business-template-preview-field is-${variant} ${value ? 'is-filled' : 'is-empty'}`}
        title={`${field.name}${field.subject ? `（${field.subject}）` : ''}`}
      >
        {value || `〔${field.name}〕`}
      </span>
    );
  };

  const renderSegments = (segments: BidTemplateLayoutSegment[]) =>
    segments.map((segment, index) => {
      if (segment.field_id) return renderField(segment.field_id, 'inline', index);
      if (segment.break) return <br key={index} />;
      if (segment.tab) return <span key={index} className="business-template-preview-tab" />;
      const className = [
        segment.bold && 'is-bold',
        segment.underline && 'is-underline',
        segment.heading_number && 'is-heading-number',
      ].filter(Boolean).join(' ');
      return <span key={index} className={className || undefined}>{segment.text}</span>;
    });

  const renderTable = (block: BidTemplateLayoutBlock, key: number) => {
    const columns = block.columns || [];
    return (
      <div key={key} className="business-template-preview-table-wrap">
        <table className={block.borders ? 'has-borders' : undefined} style={{ minWidth: `${Math.max(1, columns.length) * 4.5}em` }}>
          <colgroup>
            {columns.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}
          </colgroup>
          <tbody>
            {(block.rows || []).map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.cells.map((cell: BidTemplateLayoutCell, cellIndex: number) => (
                  <td
                    key={cellIndex}
                    colSpan={cell.col_span}
                    rowSpan={cell.row_span}
                    className={cell.borders === false ? 'no-borders' : undefined}
                  >
                    {renderBlocks(cell.blocks || [], true)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  // 连续空段只保留一个，单元格内的空段不占位。
  function renderBlocks(blocks: BidTemplateLayoutBlock[], inCell = false): ReactNode[] {
    const nodes: ReactNode[] = [];
    let previousEmpty = false;
    blocks.forEach((block, index) => {
      if (block.type === 'table') {
        nodes.push(renderTable(block, index));
        previousEmpty = false;
        return;
      }
      if (block.type === 'field') {
        nodes.push(<div key={index} className="business-template-preview-block-field">{block.field_id ? renderField(block.field_id, 'block') : null}</div>);
        previousEmpty = false;
        return;
      }
      const empty = isEmptyParagraph(block);
      if (empty && (previousEmpty || inCell)) return;
      previousEmpty = empty;
      nodes.push(
        <p key={index} className={[empty ? 'is-empty' : '', block.heading ? 'is-heading' : ''].filter(Boolean).join(' ') || undefined} style={paragraphStyle(block)}>
          {block.label && <span className="business-template-preview-label">{block.label}</span>}
          {renderSegments(block.segments || [])}
        </p>,
      );
    });
    return nodes;
  }

  return (
    <div className="business-template-preview yb-paper-scope" role="document" aria-label="商务模板版式预览">
      <div className="business-template-preview-pages">{renderBlocks(layout.blocks || [])}</div>
      <p className="business-template-preview-hint">
        按最终商务模板的原段落、表格与字段位置只读预览；字段占位以〔〕标出，填写后此处会显示对应值。Word 中最终页码与分页以导出结果为准。
      </p>
    </div>
  );
}
