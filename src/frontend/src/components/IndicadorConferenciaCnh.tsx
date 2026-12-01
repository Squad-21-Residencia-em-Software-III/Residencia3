import type { ResumoConferenciaCnh } from '../types/conferenciaCnh';
import { apresentarConferencia, dataCivilBr } from '../utils/conferenciaCnh';
import { Badge } from './ui';

/** Selo da última conferência da CNH (SCRUM-310), com o detalhe legível por leitor de tela. */
export function IndicadorConferenciaCnh({ resumo }: { resumo: ResumoConferenciaCnh | undefined }) {
  const { rotulo, tom, detalhe } = apresentarConferencia(resumo?.estado);
  const quando = resumo?.data_conferencia ? ` Última conferência em ${dataCivilBr(resumo.data_conferencia)}.` : '';
  return (
    <span className="inline-flex flex-col items-start gap-0.5" title={detalhe + quando}>
      <Badge tone={tom}>{rotulo}</Badge>
      {resumo?.data_conferencia && <span className="text-xs text-text-muted">{dataCivilBr(resumo.data_conferencia)}</span>}
      <span className="sr-only">{detalhe + quando}</span>
    </span>
  );
}
