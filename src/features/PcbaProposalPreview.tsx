import { Modal } from "../Presentation";
import { pcbaReviewMarkdown, type PcbaReviewDocument } from "../../shared/pcba-proposal";

export function PcbaProposalPreview({ document, onClose }: { document: PcbaReviewDocument; onClose: () => void }) {
  function download() {
    const file = new Blob([pcbaReviewMarkdown(document)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "PCBA清洗应用方案-对客审阅稿.md";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <Modal title="PCBA 对客审阅稿" onClose={onClose} wide>
    <article className="proposal-reader" aria-label="PCBA 对客审阅稿">
      <header className="reader-cover">
        <small>{document.label}</small>
        <h1>{document.title}</h1>
        <p>{document.recommendation}</p>
        <button type="button" onClick={download}>下载审阅稿（Markdown）</button>
      </header>
      {document.sections.map(section => <section key={section.heading}>
        <h2>{section.heading}</h2>
        {section.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
        {section.table && <div className="table-wrap"><table>
          <thead><tr>{section.table.headers.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{section.table.rows.map((row, i) => <tr key={i}>
            {row.map((cell, index) => <td key={index}>{cell}</td>)}
          </tr>)}</tbody>
        </table></div>}
      </section>)}
    </article>
  </Modal>;
}
