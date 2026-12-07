import type {
  PayloadSolicitacaoExterna,
  TipoSolicitanteExterno,
} from '../../services/api/solicitacaoExternaApi';
import type { CoordenadaMapa } from '../../types/mapa';
import { coordenadaForaDeSergipe } from '../../utils/localizacaoMapa';

export const VERSAO_AVISO_PRIVACIDADE =
  ((import.meta.env.VITE_AVISO_PRIVACIDADE_SVO_VERSAO as string | undefined) ?? '').trim() ||
  '2026-11-v1';

export const LIMITES_FORMULARIO_EXTERNO = {
  nomeSolicitante: { min: 2, max: 150 },
  nomeInstituicao: { min: 2, max: 180 },
  telefone: { min: 8, max: 30 },
  email: { min: 5, max: 255 },
  nomeFalecido: { min: 2, max: 150 },
  documentoFalecido: { max: 60 },
  endereco: { min: 3, max: 255 },
  numeroImovel: { max: 30 },
  complemento: { max: 120 },
  pontoReferencia: { max: 255 },
  descricao: { min: 5, max: 2000 },
  informacoesMedicas: { max: 2000 },
} as const;

export type TipoDocumentoSolicitante = 'CPF' | 'CNPJ';

export interface EstadoFormularioExterno {
  tipoSolicitante: TipoSolicitanteExterno;
  tipoDocumentoSolicitante: TipoDocumentoSolicitante;
  nomeInstituicao: string;
  nomeSolicitante: string;
  cpfSolicitante: string;
  cnpjSolicitante: string;
  telefoneSolicitante: string;
  emailSolicitante: string;
  nomeFalecido: string;
  documentoFalecido: string;
  localOcorrencia: string;
  coordenadas: CoordenadaMapa | null;
  numeroImovel: string;
  semNumeroImovel: boolean;
  complementoOcorrencia: string;
  pontoReferencia: string;
  dataHoraOcorrencia: string;
  descricaoOcorrencia: string;
  informacoesMedicas: string;
  cienciaAvisoPrivacidade: boolean;
  websiteHp: string;
}

export type CampoFormularioExterno = keyof EstadoFormularioExterno;
export type ErrosFormularioExterno = Partial<Record<CampoFormularioExterno, string>>;
export type EtapaFormulario = 1 | 2 | 3;

export interface CredenciaisTentativa {
  chaveIdempotencia: string;
  provaTentativa: string;
  criadaEmMs: number;
}

export const JANELA_RECUPERACAO_MS = 15 * 60 * 1000;

export function criarEstadoInicialFormulario(): EstadoFormularioExterno {
  return {
    tipoSolicitante: 'PESSOA_FISICA',
    tipoDocumentoSolicitante: 'CPF',
    nomeInstituicao: '',
    nomeSolicitante: '',
    cpfSolicitante: '',
    cnpjSolicitante: '',
    telefoneSolicitante: '',
    emailSolicitante: '',
    nomeFalecido: '',
    documentoFalecido: '',
    localOcorrencia: '',
    coordenadas: null,
    numeroImovel: '',
    semNumeroImovel: false,
    complementoOcorrencia: '',
    pontoReferencia: '',
    dataHoraOcorrencia: '',
    descricaoOcorrencia: '',
    informacoesMedicas: '',
    cienciaAvisoPrivacidade: false,
    websiteHp: '',
  };
}

const PESOS_CNPJ_DV1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const PESOS_CNPJ_DV2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/** Remove somente pontuação/espaços padrão de CPF, preservando zeros iniciais e letras indevidas. */
export function normalizarCpf(valor: string): string {
  return valor.replace(/[.\-\s]/g, '');
}

/**
 * Remove somente separadores padrão de CNPJ (`.`, `-`, `/` e espaços) e converte letras
 * ASCII (`a-z`) para maiúsculas, preservando zeros iniciais e mantendo caracteres inválidos
 * para rejeição explícita na validação.
 */
export function normalizarCnpj(valor: string): string {
  return valor
    .replace(/[.\-/\s]/g, '')
    .replace(/[a-z]/g, (caractere) => caractere.toUpperCase());
}

/** Formata CPF válido/incompleto; entradas inválidas e excedentes permanecem visíveis para rejeição. */
export function formatarCpf(valor: string): string {
  const digitos = normalizarCpf(valor);
  if (!/^\d*$/.test(digitos)) return valor;
  if (digitos.length <= 3) return digitos;
  if (digitos.length <= 6) return `${digitos.slice(0, 3)}.${digitos.slice(3)}`;
  if (digitos.length <= 9)
    return `${digitos.slice(0, 3)}.${digitos.slice(3, 6)}.${digitos.slice(6)}`;
  return `${digitos.slice(0, 3)}.${digitos.slice(3, 6)}.${digitos.slice(6, 9)}-${digitos.slice(9)}`;
}

/**
 * Formata entrada de CNPJ numérico ou alfanumérico (XX.XXX.XXX/XXXX-DD), preservando zeros
 * iniciais e convertendo letras ASCII para maiúsculas. Mantém eventual letra digitada nos
 * caracteres inválidos ou excedentes para que a validação sinalize claramente o erro de formato.
 */
export function formatarCnpj(valor: string): string {
  const entrada = valor.replace(/[a-z]/g, (caractere) => caractere.toUpperCase());
  const limpo = normalizarCnpj(entrada);
  if (!/^[0-9A-Z]*$/.test(limpo)) return entrada;
  if (limpo.length <= 2) return limpo;
  if (limpo.length <= 5) return `${limpo.slice(0, 2)}.${limpo.slice(2)}`;
  if (limpo.length <= 8) return `${limpo.slice(0, 2)}.${limpo.slice(2, 5)}.${limpo.slice(5)}`;
  if (limpo.length <= 12) {
    return `${limpo.slice(0, 2)}.${limpo.slice(2, 5)}.${limpo.slice(5, 8)}/${limpo.slice(8)}`;
  }
  return `${limpo.slice(0, 2)}.${limpo.slice(2, 5)}.${limpo.slice(5, 8)}/${limpo.slice(8, 12)}-${limpo.slice(12)}`;
}

/** Formata entrada de telefone brasileiro ((79) 99999-0000 ou fixo (79) 3234-6070). */
export function formatarTelefone(valor: string): string {
  const digitos = valor.replace(/\D/g, '').slice(0, 11);
  if (digitos.length === 0) return '';
  if (digitos.length <= 2) return `(${digitos}`;
  if (digitos.length <= 6) return `(${digitos.slice(0, 2)}) ${digitos.slice(2)}`;
  if (digitos.length <= 10) {
    return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 6)}-${digitos.slice(6)}`;
  }
  return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 7)}-${digitos.slice(7)}`;
}

/** Valida formato e dígitos verificadores de CPF. Não consulta bases externas nem comprova identidade. */
export function cpfValido(valor: string): boolean {
  const cpf = normalizarCpf(valor);
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digitos = [...cpf].map(Number);
  const calcularDigito = (quantidade: number): number => {
    let soma = 0;
    for (let i = 0; i < quantidade; i += 1) {
      soma += (digitos[i] ?? 0) * (quantidade + 1 - i);
    }
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return calcularDigito(9) === digitos[9] && calcularDigito(10) === digitos[10];
}

/**
 * Valida formato e dígitos verificadores de CNPJ numérico (legado) ou alfanumérico
 * (IN RFB nº 2.229/2024: 12 posições `[0-9A-Z]` + 2 DVs `[0-9]`, valor `charCodeAt - 48`).
 * Não consulta a Receita Federal nem certifica situação cadastral.
 */
export function cnpjValido(valor: string): boolean {
  const cnpj = normalizarCnpj(valor);
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj)) return false;
  if (/^(\d)\1{13}$/.test(cnpj) || /^0{12}/.test(cnpj)) return false;

  const calcularDv = (base: string, pesos: readonly number[]): number => {
    let soma = 0;
    for (let i = 0; i < pesos.length; i += 1) {
      soma += (base.charCodeAt(i) - 48) * pesos[i]!;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };

  const dv1 = calcularDv(cnpj.slice(0, 12), PESOS_CNPJ_DV1);
  if (dv1 !== Number(cnpj[12])) return false;

  const dv2 = calcularDv(cnpj.slice(0, 12) + String(dv1), PESOS_CNPJ_DV2);
  return dv2 === Number(cnpj[13]);
}

const REGEX_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const REGEX_TELEFONE = /^[0-9+() -]+$/;

/** Converte valor de `<input type="datetime-local">` para ISO 8601 com fuso horário local. */
export function converterDataLocalParaIso(valorLocal: string): string | null {
  const limpo = valorLocal.trim();
  if (!limpo) return null;
  const data = new Date(limpo);
  if (Number.isNaN(data.getTime())) return null;
  const deslocamentoMin = -data.getTimezoneOffset();
  const sinal = deslocamentoMin >= 0 ? '+' : '-';
  const absMin = Math.abs(deslocamentoMin);
  const horasOffset = String(Math.floor(absMin / 60)).padStart(2, '0');
  const minsOffset = String(absMin % 60).padStart(2, '0');
  const ano = data.getFullYear();
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const dia = String(data.getDate()).padStart(2, '0');
  const hora = String(data.getHours()).padStart(2, '0');
  const min = String(data.getMinutes()).padStart(2, '0');
  const seg = String(data.getSeconds()).padStart(2, '0');
  return `${ano}-${mes}-${dia}T${hora}:${min}:${seg}${sinal}${horasOffset}:${minsOffset}`;
}

export function dataHoraMaximaLocal(agora: Date = new Date()): string {
  const ano = agora.getFullYear();
  const mes = String(agora.getMonth() + 1).padStart(2, '0');
  const dia = String(agora.getDate()).padStart(2, '0');
  const hora = String(agora.getHours()).padStart(2, '0');
  const min = String(agora.getMinutes()).padStart(2, '0');
  return `${ano}-${mes}-${dia}T${hora}:${min}`;
}

export function validarEtapa(
  etapa: EtapaFormulario,
  estado: EstadoFormularioExterno,
  agora: () => Date = () => new Date(),
): ErrosFormularioExterno {
  const erros: ErrosFormularioExterno = {};
  const L = LIMITES_FORMULARIO_EXTERNO;

  if (etapa === 1) {
    if (estado.tipoSolicitante === 'INSTITUICAO') {
      const inst = estado.nomeInstituicao.trim();
      if (inst.length < L.nomeInstituicao.min) {
        erros.nomeInstituicao = `O nome da instituição deve ter no mínimo ${L.nomeInstituicao.min} caracteres.`;
      } else if (inst.length > L.nomeInstituicao.max) {
        erros.nomeInstituicao = `O nome da instituição deve ter no máximo ${L.nomeInstituicao.max} caracteres.`;
      }
    }

    const nome = estado.nomeSolicitante.trim();
    if (nome.length < L.nomeSolicitante.min) {
      erros.nomeSolicitante = `O nome do solicitante deve ter no mínimo ${L.nomeSolicitante.min} caracteres.`;
    } else if (nome.length > L.nomeSolicitante.max) {
      erros.nomeSolicitante = `O nome do solicitante deve ter no máximo ${L.nomeSolicitante.max} caracteres.`;
    }

    if (estado.tipoSolicitante === 'INSTITUICAO' && estado.tipoDocumentoSolicitante === 'CNPJ') {
      if (!estado.cnpjSolicitante.trim()) {
        erros.cnpjSolicitante = 'O CNPJ da instituição é obrigatório.';
      } else if (!cnpjValido(estado.cnpjSolicitante)) {
        erros.cnpjSolicitante = 'Informe um CNPJ válido (numérico ou alfanumérico).';
      }
    } else {
      if (!estado.cpfSolicitante.trim()) {
        erros.cpfSolicitante =
          estado.tipoSolicitante === 'INSTITUICAO'
            ? 'O CPF do representante é obrigatório.'
            : 'O CPF é obrigatório.';
      } else if (!cpfValido(estado.cpfSolicitante)) {
        erros.cpfSolicitante = 'Informe um CPF válido.';
      }
    }

    const tel = estado.telefoneSolicitante.trim();
    const qtdDigitosTel = (tel.match(/\d/g) ?? []).length;
    if (!tel) {
      erros.telefoneSolicitante = 'O telefone é obrigatório.';
    } else if (!REGEX_TELEFONE.test(tel) || qtdDigitosTel < 8 || tel.length > L.telefone.max) {
      erros.telefoneSolicitante = 'Informe um telefone válido com DDD (ao menos 8 dígitos).';
    }

    const email = estado.emailSolicitante.trim().toLowerCase();
    if (!email) {
      erros.emailSolicitante = 'O e-mail é obrigatório.';
    } else if (
      email.length < L.email.min ||
      email.length > L.email.max ||
      !REGEX_EMAIL.test(email)
    ) {
      erros.emailSolicitante = 'Informe um endereço de e-mail válido.';
    }
  }

  if (etapa === 2) {
    const falecido = estado.nomeFalecido.trim();
    if (falecido.length < L.nomeFalecido.min) {
      erros.nomeFalecido = `O nome do falecido deve ter no mínimo ${L.nomeFalecido.min} caracteres.`;
    } else if (falecido.length > L.nomeFalecido.max) {
      erros.nomeFalecido = `O nome do falecido deve ter no máximo ${L.nomeFalecido.max} caracteres.`;
    }

    if (estado.documentoFalecido.trim().length > L.documentoFalecido.max) {
      erros.documentoFalecido = `O documento do falecido deve ter no máximo ${L.documentoFalecido.max} caracteres.`;
    }

    const endereco = estado.localOcorrencia.trim();
    if (endereco.length < L.endereco.min) {
      erros.localOcorrencia = `O endereço da ocorrência deve ter no mínimo ${L.endereco.min} caracteres.`;
    } else if (endereco.length > L.endereco.max) {
      erros.localOcorrencia = `O endereço da ocorrência deve ter no máximo ${L.endereco.max} caracteres.`;
    }

    const numero = estado.numeroImovel.trim();
    if (!estado.semNumeroImovel && !numero) {
      erros.numeroImovel = 'Informe o número do imóvel ou marque a opção sem número.';
    } else if (!estado.semNumeroImovel && numero.length > L.numeroImovel.max) {
      erros.numeroImovel = `O número do imóvel deve ter no máximo ${L.numeroImovel.max} caracteres.`;
    }

    if (estado.complementoOcorrencia.trim().length > L.complemento.max) {
      erros.complementoOcorrencia = `O complemento deve ter no máximo ${L.complemento.max} caracteres.`;
    }

    if (estado.pontoReferencia.trim().length > L.pontoReferencia.max) {
      erros.pontoReferencia = `O ponto de referência deve ter no máximo ${L.pontoReferencia.max} caracteres.`;
    }
  }

  if (etapa === 3) {
    const iso = converterDataLocalParaIso(estado.dataHoraOcorrencia);
    if (!estado.dataHoraOcorrencia.trim()) {
      erros.dataHoraOcorrencia = 'A data e hora da ocorrência são obrigatórias.';
    } else if (!iso) {
      erros.dataHoraOcorrencia = 'Informe uma data e hora válidas.';
    } else if (new Date(iso).getTime() > agora().getTime()) {
      erros.dataHoraOcorrencia = 'A data e hora da ocorrência não podem estar no futuro.';
    }

    const desc = estado.descricaoOcorrencia.trim();
    if (desc.length < L.descricao.min) {
      erros.descricaoOcorrencia = `A descrição da ocorrência deve ter no mínimo ${L.descricao.min} caracteres.`;
    } else if (desc.length > L.descricao.max) {
      erros.descricaoOcorrencia = `A descrição da ocorrência deve ter no máximo ${L.descricao.max} caracteres.`;
    }

    if (estado.informacoesMedicas.trim().length > L.informacoesMedicas.max) {
      erros.informacoesMedicas = `As informações médicas devem ter no máximo ${L.informacoesMedicas.max} caracteres.`;
    }

    if (!estado.cienciaAvisoPrivacidade) {
      erros.cienciaAvisoPrivacidade = 'Confirme a ciência do aviso de privacidade para continuar.';
    }
  }

  return erros;
}

export function validarFormularioCompleto(
  estado: EstadoFormularioExterno,
  agora: () => Date = () => new Date(),
): { erros: ErrosFormularioExterno; primeiraEtapaComErro: EtapaFormulario | null } {
  const e1 = validarEtapa(1, estado, agora);
  const e2 = validarEtapa(2, estado, agora);
  const e3 = validarEtapa(3, estado, agora);
  const erros: ErrosFormularioExterno = { ...e1, ...e2, ...e3 };
  const primeiraEtapaComErro: EtapaFormulario | null =
    Object.keys(e1).length > 0
      ? 1
      : Object.keys(e2).length > 0
        ? 2
        : Object.keys(e3).length > 0
          ? 3
          : null;
  return { erros, primeiraEtapaComErro };
}

/** Mapeia nomes de campos retornados em erros 400 do backend para os campos e etapas do formulário. */
const MAPA_CAMPO_API: Record<string, { campo: CampoFormularioExterno; etapa: EtapaFormulario }> = {
  tipo_solicitante: { campo: 'tipoSolicitante', etapa: 1 },
  nome_instituicao: { campo: 'nomeInstituicao', etapa: 1 },
  nome_solicitante: { campo: 'nomeSolicitante', etapa: 1 },
  cpf_solicitante: { campo: 'cpfSolicitante', etapa: 1 },
  cnpj_solicitante: { campo: 'cnpjSolicitante', etapa: 1 },
  telefone_solicitante: { campo: 'telefoneSolicitante', etapa: 1 },
  email_solicitante: { campo: 'emailSolicitante', etapa: 1 },
  nome_falecido: { campo: 'nomeFalecido', etapa: 2 },
  documento_falecido: { campo: 'documentoFalecido', etapa: 2 },
  local_ocorrencia: { campo: 'localOcorrencia', etapa: 2 },
  numero_imovel: { campo: 'numeroImovel', etapa: 2 },
  sem_numero_imovel: { campo: 'numeroImovel', etapa: 2 },
  complemento_ocorrencia: { campo: 'complementoOcorrencia', etapa: 2 },
  ponto_referencia: { campo: 'pontoReferencia', etapa: 2 },
  latitude_ocorrencia: { campo: 'localOcorrencia', etapa: 2 },
  longitude_ocorrencia: { campo: 'localOcorrencia', etapa: 2 },
  data_hora_ocorrencia: { campo: 'dataHoraOcorrencia', etapa: 3 },
  descricao_ocorrencia: { campo: 'descricaoOcorrencia', etapa: 3 },
  informacoes_medicas: { campo: 'informacoesMedicas', etapa: 3 },
  ciencia_aviso_privacidade: { campo: 'cienciaAvisoPrivacidade', etapa: 3 },
  versao_aviso_privacidade: { campo: 'cienciaAvisoPrivacidade', etapa: 3 },
};

export function mapearErrosApiParaFormulario(
  detalhes: Array<{ campo: string; mensagem: string }>,
): { erros: ErrosFormularioExterno; primeiraEtapaComErro: EtapaFormulario | null } {
  const erros: ErrosFormularioExterno = {};
  let primeiraEtapa: EtapaFormulario | null = null;
  for (const item of detalhes) {
    const destino = MAPA_CAMPO_API[item.campo];
    if (!destino) continue;
    if (!erros[destino.campo]) {
      erros[destino.campo] = item.mensagem;
    }
    if (primeiraEtapa === null || destino.etapa < primeiraEtapa) {
      primeiraEtapa = destino.etapa;
    }
  }
  return { erros, primeiraEtapaComErro: primeiraEtapa };
}

/** Monta o payload estrito esperado por `POST /api/solicitacoes-svo/externas`. */
export function montarPayloadSolicitacaoExterna(
  estado: EstadoFormularioExterno,
): PayloadSolicitacaoExterna {
  const dataIso = converterDataLocalParaIso(estado.dataHoraOcorrencia) ?? estado.dataHoraOcorrencia;
  const foraDeSergipe = estado.coordenadas ? coordenadaForaDeSergipe(estado.coordenadas) : false;

  const payload: PayloadSolicitacaoExterna = {
    tipo_solicitante: estado.tipoSolicitante,
    nome_solicitante: estado.nomeSolicitante.trim(),
    telefone_solicitante: estado.telefoneSolicitante.trim(),
    email_solicitante: estado.emailSolicitante.trim().toLowerCase(),
    nome_falecido: estado.nomeFalecido.trim(),
    local_ocorrencia: estado.localOcorrencia.trim(),
    sem_numero_imovel: estado.semNumeroImovel,
    fora_area_cobertura: foraDeSergipe,
    descricao_ocorrencia: estado.descricaoOcorrencia.trim(),
    data_hora_ocorrencia: dataIso,
    ciencia_aviso_privacidade: true,
    versao_aviso_privacidade: VERSAO_AVISO_PRIVACIDADE,
  };

  if (estado.tipoSolicitante === 'INSTITUICAO') {
    if (estado.nomeInstituicao.trim()) {
      payload.nome_instituicao = estado.nomeInstituicao.trim();
    }
    if (estado.tipoDocumentoSolicitante === 'CNPJ') {
      payload.cnpj_solicitante = normalizarCnpj(estado.cnpjSolicitante);
    } else {
      payload.cpf_solicitante = normalizarCpf(estado.cpfSolicitante);
    }
  } else {
    payload.cpf_solicitante = normalizarCpf(estado.cpfSolicitante);
  }
  if (estado.documentoFalecido.trim()) {
    payload.documento_falecido = estado.documentoFalecido.trim();
  }
  if (!estado.semNumeroImovel && estado.numeroImovel.trim()) {
    payload.numero_imovel = estado.numeroImovel.trim();
  }
  if (estado.complementoOcorrencia.trim()) {
    payload.complemento_ocorrencia = estado.complementoOcorrencia.trim();
  }
  if (estado.pontoReferencia.trim()) {
    payload.ponto_referencia = estado.pontoReferencia.trim();
  }
  if (estado.coordenadas) {
    payload.latitude_ocorrencia = estado.coordenadas.latitude;
    payload.longitude_ocorrencia = estado.coordenadas.longitude;
  }
  if (estado.informacoesMedicas.trim()) {
    payload.informacoes_medicas = estado.informacoesMedicas.trim();
  }
  // Omitido quando vazio para compatibilidade estrita com o validador do servidor;
  // enviado apenas se preenchido (armadilha contra preenchimento automatizado).
  if (estado.websiteHp.trim()) {
    payload.website_hp = estado.websiteHp;
  }

  return payload;
}

function bytesParaBase64Url(bytes: Uint8Array): string {
  let binario = '';
  for (const byte of bytes) {
    binario += String.fromCharCode(byte);
  }
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Gera chave de idempotência e prova de tentativa (32 bytes do CSPRNG em Base64URL = 43 chars),
 * mantidas exclusivamente em memória durante a intenção de envio e nunca derivadas de dados do cidadão.
 */
export function gerarCredenciaisTentativa(): CredenciaisTentativa {
  const bytesProva = new Uint8Array(32);
  crypto.getRandomValues(bytesProva);
  const provaTentativa = bytesParaBase64Url(bytesProva);

  let sufixoChave: string;
  if (typeof crypto.randomUUID === 'function') {
    sufixoChave = crypto.randomUUID();
  } else {
    const bytesChave = new Uint8Array(16);
    crypto.getRandomValues(bytesChave);
    sufixoChave = bytesParaBase64Url(bytesChave);
  }

  return {
    chaveIdempotencia: `svo-${sufixoChave}`,
    provaTentativa,
    criadaEmMs: Date.now(),
  };
}
