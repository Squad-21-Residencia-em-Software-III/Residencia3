/**
 * BL25/RN17 - Regras puras da sugestão de motorista para uma multa.
 *
 * Esta camada não acessa o banco nem altera vínculo. Recebe as janelas de deslocamentos
 * efetivamente realizados do veículo (viagens administrativas ou ordens SVO) e devolve candidatos
 * com justificativa e avisos. Mesmo o candidato único é apenas uma sugestão: a responsabilidade
 * exige decisão humana explícita e nada aqui atribui responsabilidade legal, pontos ou penalidade.
 */

export const FUSO_CIVIL = 'America/Sao_Paulo';

/** Origens possíveis de evidência. `MANUAL` é a decisão humana sem evidência do sistema. */
export const ORIGENS_EVIDENCIA = ['VIAGEM_ADMINISTRATIVA', 'ORDEM_SVO', 'DESLOCAMENTO_SVO', 'MANUAL'] as const;
export type OrigemEvidenciaDecisao = (typeof ORIGENS_EVIDENCIA)[number];
export type OrigemJanela = Exclude<OrigemEvidenciaDecisao, 'MANUAL'>;

/**
 * Limite de uma janela sem encerramento. Uma viagem com saída efetiva e sem chegada só é
 * considerada (sempre como ambígua) até este prazo após a saída, para que um registro esquecido
 * em aberto não apareça como candidato em todas as multas posteriores.
 * Parâmetro operacional ainda sujeito à confirmação com a FSPH.
 */
export const JANELA_ABERTA_MAXIMA_HORAS = 24;

export interface JanelaRealizada {
  origem: OrigemJanela;
  registro_id: number;
  motorista_id: number;
  motorista_nome: string | null;
  status: string;
  /** Saída efetiva registrada. */
  inicio: Date;
  /** Chegada/conclusão efetiva; nula quando o encerramento não foi registrado. */
  fim: Date | null;
  inicio_exato?: string;
  fim_exato?: string | null;
  no_limite_registrado?: boolean;
}

export type ConfiancaCandidato = 'JANELA_COMPLETA' | 'JANELA_INCOMPLETA';

export interface EvidenciaCandidato {
  origem: OrigemJanela;
  registro_id: number;
  confianca: ConfiancaCandidato;
  no_limite_da_janela: boolean;
  janela: { inicio: string; fim: string | null };
  justificativa: string;
}

export interface CandidatoMotorista {
  motorista_id: number;
  motorista_nome: string | null;
  confianca: ConfiancaCandidato;
  /** O horário da infração coincide exatamente com a saída ou a chegada registrada. */
  no_limite_da_janela: boolean;
  origem: OrigemJanela;
  janela: { inicio: string; fim: string | null };
  /** Registros que sustentam o candidato (o mesmo motorista pode ter mais de um). */
  evidencias: EvidenciaCandidato[];
  justificativa: string;
}

export type CodigoAviso =
  | 'HORARIO_INSUFICIENTE'
  | 'NENHUM_CANDIDATO'
  | 'CANDIDATO_UNICO'
  | 'MULTIPLOS_CANDIDATOS'
  | 'JANELA_INCOMPLETA'
  | 'SOMENTE_PLANEJAMENTO'
  | 'RESULTADO_LIMITADO';

export interface AvisoSugestao {
  codigo: CodigoAviso;
  mensagem: string;
}

export interface SugestaoMotoristas {
  candidatos: CandidatoMotorista[];
  avisos: AvisoSugestao[];
}

const ROTULO_ORIGEM: Record<OrigemJanela, string> = {
  VIAGEM_ADMINISTRATIVA: 'Viagem administrativa',
  ORDEM_SVO: 'Ordem SVO',
  DESLOCAMENTO_SVO: 'Deslocamento SVO',
};

/** Data/hora civil (America/Sao_Paulo) legível: 15/11/2026 08:30. */
export function formatarInstanteCivil(data: Date): string {
  const partes = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO_CIVIL,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(data);
  const valor = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '';
  return `${valor('day')}/${valor('month')}/${valor('year')} ${valor('hour')}:${valor('minute')}`;
}

/** Janela efetiva cobre o instante? Limites inclusivos; sem fim, a janela é aberta (ambígua). */
function cobreInstante(janela: JanelaRealizada, instante: Date): boolean {
  const t = instante.getTime();
  if (janela.inicio.getTime() > t) return false;
  if (janela.fim === null) {
    return t - janela.inicio.getTime() <= JANELA_ABERTA_MAXIMA_HORAS * 3_600_000;
  }
  return t <= janela.fim.getTime();
}

function justificar(janela: JanelaRealizada, instante: Date, noLimite: boolean): string {
  const rotulo = `${ROTULO_ORIGEM[janela.origem]} #${janela.registro_id}`;
  const saida = formatarInstanteCivil(janela.inicio);
  const infracao = formatarInstanteCivil(instante);
  if (janela.fim === null) {
    return (
      `${rotulo}: saída efetiva em ${saida}, sem horário de encerramento registrado. ` +
      `Não é possível confirmar se o veículo ainda estava com este motorista às ${infracao}; analise antes de decidir.`
    );
  }
  const base =
    `${rotulo}: saída efetiva em ${saida} e chegada efetiva em ${formatarInstanteCivil(janela.fim)} ` +
    `incluem o horário da infração (${infracao}).`;
  return noLimite
    ? `${base} O horário coincide exatamente com o limite da janela registrada; confira o registro.`
    : base;
}

function noLimite(janela: JanelaRealizada, instante: Date): boolean {
  const t = instante.getTime();
  return janela.inicio.getTime() === t || (janela.fim !== null && janela.fim.getTime() === t);
}

/**
 * Agrupa por motorista (um mesmo motorista com várias ordens do mesmo deslocamento não é
 * ambiguidade), ordena de forma estável e produz os avisos.
 *
 * @param planejadasSemRealizacao registros do veículo apenas planejados para o instante (sem saída
 * efetiva). Entram só como aviso: planejamento não comprova quem conduziu e não vira candidato.
 */
export function montarSugestao(
  janelas: JanelaRealizada[],
  instante: Date,
  planejadasSemRealizacao = 0,
  resultadoLimitado = false
): SugestaoMotoristas {
  const porMotorista = new Map<number, JanelaRealizada[]>();
  for (const janela of janelas) {
    if (!cobreInstante(janela, instante)) continue;
    const lista = porMotorista.get(janela.motorista_id) ?? [];
    lista.push(janela);
    porMotorista.set(janela.motorista_id, lista);
  }

  const candidatos: CandidatoMotorista[] = [];
  for (const [motoristaId, lista] of porMotorista) {
    // Representante: prefere janela completa e, entre iguais, a de saída mais antiga e menor id.
    const ordenadas = [...lista].sort(
      (a, b) =>
        Number(a.fim === null) - Number(b.fim === null) ||
        a.inicio.getTime() - b.inicio.getTime() ||
        a.registro_id - b.registro_id
    );
    const principal = ordenadas[0];
    const limite = principal.no_limite_registrado ?? noLimite(principal, instante);
    candidatos.push({
      motorista_id: motoristaId,
      motorista_nome: principal.motorista_nome,
      confianca: principal.fim === null ? 'JANELA_INCOMPLETA' : 'JANELA_COMPLETA',
      no_limite_da_janela: limite,
      origem: principal.origem,
      janela: {
        inicio: principal.inicio_exato ?? principal.inicio.toISOString(),
        fim: principal.fim_exato ?? (principal.fim?.toISOString() ?? null),
      },
      evidencias: ordenadas.map((j) => {
        const limiteEvidencia = j.no_limite_registrado ?? noLimite(j, instante);
        return {
          origem: j.origem,
          registro_id: j.registro_id,
          confianca: j.fim === null ? 'JANELA_INCOMPLETA' : 'JANELA_COMPLETA',
          no_limite_da_janela: limiteEvidencia,
          janela: { inicio: j.inicio_exato ?? j.inicio.toISOString(), fim: j.fim_exato ?? (j.fim?.toISOString() ?? null) },
          justificativa: justificar(j, instante, limiteEvidencia),
        };
      }),
      justificativa: justificar(principal, instante, limite),
    });
  }
  candidatos.sort(
    (a, b) =>
      Number(a.confianca === 'JANELA_INCOMPLETA') - Number(b.confianca === 'JANELA_INCOMPLETA') ||
      a.motorista_id - b.motorista_id
  );

  const avisos: AvisoSugestao[] = [];
  if (resultadoLimitado) {
    avisos.push({ codigo: 'RESULTADO_LIMITADO', mensagem: 'A consulta excedeu o limite de deslocamentos. Podem existir outros candidatos.' });
  } else if (candidatos.length === 0) {
    avisos.push({
      codigo: 'NENHUM_CANDIDATO',
      mensagem:
        'Nenhuma viagem ou ordem efetivamente realizada cobre o horário da infração para este veículo. ' +
        'O vínculo pode ficar em aberto ou ser informado manualmente, com justificativa.',
    });
  } else if (candidatos.length === 1) {
    avisos.push({
      codigo: 'CANDIDATO_UNICO',
      mensagem:
        'Um único candidato foi encontrado. É apenas uma sugestão: o vínculo só é gravado após sua confirmação explícita.',
    });
  } else {
    avisos.push({
      codigo: 'MULTIPLOS_CANDIDATOS',
      mensagem:
        `${candidatos.length} motoristas têm deslocamento registrado neste horário (sobreposição). ` +
        'Analise as justificativas e decida; o sistema não escolhe entre eles.',
    });
  }
  if (janelas.some((j) => j.fim === null && cobreInstante(j, instante))) {
    avisos.push({
      codigo: 'JANELA_INCOMPLETA',
      mensagem:
        'Há candidato com deslocamento sem horário de encerramento registrado. Os dados são insuficientes para confirmar a condução.',
    });
  }
  if (planejadasSemRealizacao > 0) {
    avisos.push({
      codigo: 'SOMENTE_PLANEJAMENTO',
      mensagem:
        `${planejadasSemRealizacao} registro(s) apenas planejado(s) para este veículo e horário, sem saída efetiva. ` +
        'Planejamento não comprova quem conduziu e não é apresentado como candidato.',
    });
  }

  return { candidatos, avisos };
}

/** Texto aceito para o horário da infração: civil (sem fuso) ou absoluto (Z/offset). */
const RE_INSTANTE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/;

export type TipoInstante = 'CIVIL' | 'ABSOLUTO';

/**
 * Valida o texto do horário. Sem fuso, é horário civil de America/Sao_Paulo (como o campo datetime-local do formulário).
 * Retorna `null` quando o formato ou o calendário é inválido (ex.: 31/02).
 */
export function classificarInstante(entrada: string): TipoInstante | null {
  const m = RE_INSTANTE.exec(entrada.trim());
  if (!m) return null;
  const [ano, mes, dia, hora, minuto, segundo] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number);
  if (hora > 23 || minuto > 59 || segundo > 59) return null;
  const conferido = new Date(Date.UTC(ano, mes - 1, dia));
  if (
    conferido.getUTCFullYear() !== ano ||
    conferido.getUTCMonth() !== mes - 1 ||
    conferido.getUTCDate() !== dia
  ) {
    return null;
  }
  return m[7] ? 'ABSOLUTO' : 'CIVIL';
}
