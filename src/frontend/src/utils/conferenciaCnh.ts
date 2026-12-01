import type { BadgeTone } from '../components/ui/Badge';
import type { EstadoConferenciaCnh, FonteConferenciaCnh, ResultadoConferenciaCnh } from '../types/conferenciaCnh';

/**
 * Apresentação da conferência da CNH (SCRUM-310). Quem decide o estado é o servidor; aqui só há
 * rótulo, tom e texto. Só "conferida manualmente" é positiva, e sempre como resultado declarado.
 */
export interface ApresentacaoConferencia {
  rotulo: string;
  tom: BadgeTone;
  detalhe: string;
}

export const FONTES_CONFERENCIA: { valor: FonteConferenciaCnh; rotulo: string; descricao: string }[] = [
  {
    valor: 'PORTAL_SENATRAN',
    rotulo: 'Portal de Serviços SENATRAN',
    descricao: 'Validação feita no portal oficial pelo canal autorizado pela FSPH.',
  },
  {
    valor: 'CNH_DIGITAL_APRESENTADA',
    rotulo: 'CNH Digital apresentada pelo titular',
    descricao: 'Conferência visual da CNH Digital no aparelho do titular.',
  },
  {
    valor: 'DOCUMENTO_FISICO_APRESENTADO',
    rotulo: 'Documento físico apresentado',
    descricao: 'Conferência do documento impresso apresentado pelo titular.',
  },
];

export const RESULTADOS_CONFERENCIA: { valor: ResultadoConferenciaCnh; rotulo: string }[] = [
  { valor: 'CONFERE', rotulo: 'Confere com o cadastro' },
  { valor: 'DIVERGENTE', rotulo: 'Divergente do cadastro' },
  { valor: 'INCONCLUSIVA', rotulo: 'Inconclusiva' },
  { valor: 'FONTE_INDISPONIVEL', rotulo: 'Fonte indisponível' },
];

export const AVISO_DADOS_CONFERENCIA =
  'Não informe CPF, número da CNH, código de segurança, senhas nem anexe cópias. Registre só o necessário para entender o resultado.';

export const AVISO_CONFERENCIA_MANUAL =
  'Conferência manual com resultado declarado pelo responsável. Não há integração oficial ativada.';

const ROTULO_FONTE = Object.fromEntries(FONTES_CONFERENCIA.map((f) => [f.valor, f.rotulo])) as Record<FonteConferenciaCnh, string>;
const ROTULO_RESULTADO = Object.fromEntries(RESULTADOS_CONFERENCIA.map((r) => [r.valor, r.rotulo])) as Record<ResultadoConferenciaCnh, string>;

export const rotuloFonte = (fonte: FonteConferenciaCnh) => ROTULO_FONTE[fonte] ?? 'Fonte não reconhecida';
export const rotuloResultado = (resultado: ResultadoConferenciaCnh) => ROTULO_RESULTADO[resultado] ?? 'Resultado não reconhecido';

/** Seis ou mais dígitos seguidos (ignorando espaço, ponto e hífen): espelho da regra do servidor. */
export function contemSequenciaDeDigitos(texto: string): boolean {
  return /\d{6,}/.test(texto.replace(/[\s.-]/g, ''));
}

export function apresentarConferencia(estado: EstadoConferenciaCnh | undefined): ApresentacaoConferencia {
  switch (estado) {
    case 'CONFERIDA_MANUALMENTE':
      return { rotulo: 'Conferida manualmente', tom: 'success', detalhe: 'Resultado declarado pelo responsável, sem integração oficial.' };
    case 'DIVERGENTE':
      return { rotulo: 'Divergente', tom: 'danger', detalhe: 'A última conferência encontrou divergência com o cadastro.' };
    case 'INCONCLUSIVA':
      return { rotulo: 'Inconclusiva', tom: 'warning', detalhe: 'A última conferência não permitiu concluir. Não é um resultado positivo.' };
    case 'FONTE_INDISPONIVEL':
      return { rotulo: 'Fonte indisponível', tom: 'warning', detalhe: 'A fonte não pôde ser consultada. Não é um resultado positivo.' };
    case 'NAO_APLICAVEL_APOS_ALTERACAO':
      return { rotulo: 'Conferir de novo', tom: 'neutral', detalhe: 'A CNH foi alterada depois da última conferência; ela não vale para os dados atuais.' };
    case 'NAO_VERIFICADA':
      return { rotulo: 'Não verificada', tom: 'neutral', detalhe: 'Nenhuma conferência registrada.' };
    default:
      return { rotulo: 'Conferência indisponível', tom: 'neutral', detalhe: 'O servidor não informou a conferência.' };
  }
}

/** Data civil AAAA-MM-DD em DD/MM/AAAA, sem conversão de fuso. */
export function dataCivilBr(data: string | null | undefined): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(data ?? '');
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : '—';
}

/** Instante de gravação no horário de Brasília. */
export function instanteBr(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(data);
}
