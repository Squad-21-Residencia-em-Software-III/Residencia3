import type { IndicacaoCnh } from '../types/motorista';
import { apresentarCnh } from '../utils/situacaoCnh';
import { Badge } from './ui';

/** Selo da situação da CNH (SCRUM-309): ícone + texto, com o detalhe legível por leitor de tela. */
export function IndicadorCnh({ indicacao, mostrarDetalhe = false }: { indicacao: IndicacaoCnh | undefined; mostrarDetalhe?: boolean }) {
  const { rotulo, tom, detalhe } = apresentarCnh(indicacao);
  return (
    <span className="inline-flex flex-col items-start gap-0.5" title={detalhe}>
      <Badge tone={tom}>{rotulo}</Badge>
      {indicacao?.impedido_por_validade && indicacao.situacao !== 'VENCIDA' && (
        <Badge tone="danger">Impedimento pela validade</Badge>
      )}
      {/* Lido logo após o selo; visível quando a tela tem espaço para o detalhe */}
      <span className={mostrarDetalhe ? 'text-xs text-text-muted' : 'sr-only'}>
        {detalhe}
      </span>
    </span>
  );
}
