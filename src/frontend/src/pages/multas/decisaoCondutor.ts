import type {
  CandidatoMotorista,
  OrigemEvidenciaVinculo,
  SugestaoMotoristas,
  TipoDecisaoVinculo,
} from '../../types/multa';

/**
 * BL25/RN17 - Escolha do gestor sobre o condutor da infração.
 * Nenhuma escolha é gravada sozinha: o vínculo só vai ao servidor depois da confirmação explícita
 * (e o servidor revalida escopo, evidência, versão e motivo).
 */
export type ModoCondutor = 'inalterado' | 'candidato' | 'manual' | 'sem_vinculo';

export interface EscolhaCondutor {
  modo: ModoCondutor;
  /** Motorista da sugestão escolhido (`modo === 'candidato'`). */
  candidatoMotoristaId: number | null;
  /** Motorista escolhido na lista completa (`modo === 'manual'`). */
  motoristaManualId: string;
  motivo: string;
  confirmado: boolean;
}

export const ESCOLHA_INICIAL: EscolhaCondutor = {
  modo: 'inalterado',
  candidatoMotoristaId: null,
  motoristaManualId: '',
  motivo: '',
  confirmado: false,
};

export const MOTIVO_MAXIMO = 500;

export interface DecisaoResolvida {
  motorista_id: number | null;
  origem_evidencia: OrigemEvidenciaVinculo;
  evidencia_id: number | null;
  motivo: string | null;
  tipo: TipoDecisaoVinculo;
  /** O motivo é obrigatório nesta decisão (correção, remoção, manual ou dados insuficientes). */
  exigeMotivo: boolean;
}

export interface ResolucaoCondutor {
  /** `null` quando nada muda (nenhuma decisão a registrar). */
  decisao: DecisaoResolvida | null;
  /** Por que a decisão ainda não pode ser enviada; `null` quando está pronta. */
  erro: string | null;
}

function tipoDe(atual: number | null, novo: number | null): TipoDecisaoVinculo {
  if (atual === null && novo === null) return 'SEM_VINCULO';
  if (atual === null) return 'VINCULO';
  if (novo === null) return 'REMOCAO';
  return 'CORRECAO';
}

export function encontrarCandidato(
  sugestao: SugestaoMotoristas | null,
  motoristaId: number | null,
): CandidatoMotorista | undefined {
  return sugestao?.candidatos.find((c) => c.motorista_id === motoristaId);
}

/**
 * Traduz a escolha em decisão e diz o que falta para enviá-la.
 * @param motoristaAtualId vínculo hoje gravado (`null` = sem vínculo).
 */
export function resolverDecisao(
  escolha: EscolhaCondutor,
  sugestao: SugestaoMotoristas | null,
  motoristaAtualId: number | null,
): ResolucaoCondutor {
  if (escolha.modo === 'inalterado') return { decisao: null, erro: null };

  let motoristaId: number | null;
  let origem: OrigemEvidenciaVinculo = 'MANUAL';
  let evidenciaId: number | null = null;
  let motivoPorEvidencia = false;

  if (escolha.modo === 'candidato') {
    if (sugestao?.avisos.some((aviso) => aviso.codigo === 'RESULTADO_LIMITADO')) {
      return { decisao: null, erro: 'A consulta foi limitada e pode haver outros candidatos. Não confirme um resultado parcial.' };
    }
    const candidato = encontrarCandidato(sugestao, escolha.candidatoMotoristaId);
    if (!candidato) {
      return { decisao: null, erro: 'A sugestão mudou. Selecione o motorista novamente.' };
    }
    motoristaId = candidato.motorista_id;
    origem = candidato.evidencias[0].origem;
    evidenciaId = candidato.evidencias[0].registro_id;
    motivoPorEvidencia = candidato.evidencias[0].confianca === 'JANELA_INCOMPLETA';
  } else if (escolha.modo === 'manual') {
    if (!escolha.motoristaManualId) {
      return { decisao: null, erro: 'Selecione o motorista.' };
    }
    motoristaId = Number(escolha.motoristaManualId);
  } else {
    motoristaId = null;
  }

  // Escolher quem já está vinculado não muda nada.
  if (motoristaId !== null && motoristaId === motoristaAtualId) {
    return escolha.modo === 'manual'
      ? { decisao: null, erro: 'Este motorista já está vinculado à multa.' }
      : { decisao: null, erro: null };
  }

  const tipo = tipoDe(motoristaAtualId, motoristaId);
  const exigeMotivo =
    escolha.modo !== 'candidato' || tipo === 'CORRECAO' || tipo === 'REMOCAO' || motivoPorEvidencia;
  const motivo = escolha.motivo.trim();

  const decisao: DecisaoResolvida = {
    motorista_id: motoristaId,
    origem_evidencia: origem,
    evidencia_id: evidenciaId,
    motivo: motivo || null,
    tipo,
    exigeMotivo,
  };

  if (exigeMotivo && !motivo) {
    return { decisao, erro: 'Informe o motivo da decisão.' };
  }
  if (motivo.length > MOTIVO_MAXIMO) {
    return { decisao, erro: `O motivo deve ter no máximo ${MOTIVO_MAXIMO} caracteres.` };
  }
  if (!escolha.confirmado) {
    return { decisao, erro: 'Confirme que revisou a evidência e assume esta decisão.' };
  }
  return { decisao, erro: null };
}
