import { db } from '../config/database';
import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { hojeNoFusoLocal, partesNoFusoLocal } from '../exportadores/formatacao';
import { gerarPdf } from '../exportadores/pdfExportador';
import type { TabelaExportavel } from '../exportadores/tipos';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { roteiroAdministrativoModel } from '../models/roteiroAdministrativoModel';
import { viagemModel, type StatusViagem, type ViagemDetalhada } from '../models/viagemModel';
import type { TipoOperacao } from '../validators/viagemSchemas';
import { garantirAcesso } from './viagemService';

export interface AutorFicha {
  id: number;
  perfil: Perfil;
}

export interface FichaViagemExportada {
  nomeArquivo: string;
  contentType: string;
  conteudo: Buffer;
}

const NAO_REGISTRADO = 'Não registrado';
// O PDF corta a célula em 4 linhas; textos maiores seguem em linhas de continuação
const MAX_CARACTERES_POR_LINHA = 400;

const ROTULO_STATUS: Record<StatusViagem, string> = {
  AGENDADA: 'Agendada',
  EM_ANDAMENTO: 'Em andamento',
  NO_LOCAL: 'No local',
  CONCLUIDA: 'Concluída',
  CANCELADA: 'Cancelada',
};

const ROTULO_PARADA: Record<string, string> = {
  PENDENTE: 'pendente',
  REALIZADA: 'realizada',
  NAO_REALIZADA: 'não realizada',
};

const MOTORISTA_DA_OPERACAO: Partial<Record<Perfil, TipoOperacao>> = {
  [PERFIS.MOTORISTA_FROTA]: 'ADMINISTRATIVA',
  [PERFIS.MOTORISTA_SVO]: 'SVO',
};

function dataHora(valor: Date | string | null | undefined): string {
  if (!valor) return NAO_REGISTRADO;
  const instante = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(instante.getTime())) return NAO_REGISTRADO;
  const p = partesNoFusoLocal(instante);
  const dois = (n: number) => String(n).padStart(2, '0');
  return `${dois(p.dia)}/${dois(p.mes)}/${p.ano} ${dois(p.hora)}:${dois(p.minuto)}`;
}

function texto(valor: string | null | undefined): string {
  const limpo = (valor ?? '').replace(/\s+/g, ' ').trim();
  return limpo || NAO_REGISTRADO;
}

function km(valor: number | string | null | undefined): string {
  if (valor === null || valor === undefined || valor === '') return NAO_REGISTRADO;
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return NAO_REGISTRADO;
  return `${numero.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`;
}

function linhasDoCampo(campo: string, valor: string): Record<string, unknown>[] {
  if (valor.length <= MAX_CARACTERES_POR_LINHA) return [{ campo, valor }];
  const partes: string[] = [];
  let resto = valor;
  while (resto.length > MAX_CARACTERES_POR_LINHA) {
    const corte = resto.lastIndexOf(' ', MAX_CARACTERES_POR_LINHA);
    const fim = corte > MAX_CARACTERES_POR_LINHA / 2 ? corte : MAX_CARACTERES_POR_LINHA;
    partes.push(resto.slice(0, fim).trim());
    resto = resto.slice(fim).trim();
  }
  if (resto) partes.push(resto);
  return partes.map((parte, i) => ({ campo: i === 0 ? campo : `${campo} (continuação)`, valor: parte }));
}

// Somente a titularidade decide o acesso do motorista; fora dela a viagem "não existe" para ele.
async function buscarNoEscopo(tipo: TipoOperacao, id: number, autor: AutorFicha) {
  const operacaoDoMotorista = MOTORISTA_DA_OPERACAO[autor.perfil];
  if (operacaoDoMotorista) {
    if (operacaoDoMotorista !== tipo) throw new AppError('Você não tem permissão para esta viagem', 403);
  } else {
    garantirAcesso(autor.perfil, tipo);
  }

  const viagem = await viagemModel.buscarPorId(tipo, id);
  if (!viagem) throw new AppError('Viagem não encontrada', 404);

  if (operacaoDoMotorista) {
    const vinculado = await db('motoristas').where({ id: viagem.motorista_id, usuario_id: autor.id }).first('id');
    if (!vinculado) throw new AppError('Viagem não encontrada', 404);
  }
  return viagem;
}

export function montarFicha(
  viagem: ViagemDetalhada,
  paradas: Array<{ ordem: number; endereco: string; estado: string }>,
): TabelaExportavel {
  const adm = viagem.tipo_operacao === 'ADMINISTRATIVA';
  const campos: Array<[string, string]> = [
    ['Operação', adm ? 'Viagem administrativa' : 'Ordem SVO'],
    [adm ? 'Viagem' : 'Ordem', `nº ${viagem.id}`],
    ['Solicitação vinculada', viagem.solicitacao_id ? `nº ${viagem.solicitacao_id}` : NAO_REGISTRADO],
    ['Status', ROTULO_STATUS[viagem.status] ?? viagem.status],
    [adm ? 'Solicitante' : 'Registrado por', texto(viagem.solicitante_nome)],
  ];
  if (adm) campos.push(['Origem', texto(viagem.origem)]);
  paradas.forEach((parada) => {
    campos.push([`Parada ${parada.ordem}`, `${texto(parada.endereco)} (${ROTULO_PARADA[parada.estado] ?? parada.estado})`]);
  });
  campos.push([adm ? 'Destino' : 'Local da ocorrência', texto(viagem.destino)]);
  if (adm) campos.push(['Finalidade', texto(viagem.finalidade)]);
  campos.push(
    ['Início previsto', dataHora(viagem.inicio_previsto)],
    ['Fim previsto', dataHora(viagem.fim_previsto)],
    ['Saída efetiva', dataHora(viagem.data_hora_efetiva_saida)],
    [adm ? 'Chegada efetiva' : 'Conclusão efetiva', dataHora(viagem.data_hora_efetiva_chegada)],
    ['Veículo', viagem.veiculo_placa ? `${viagem.veiculo_placa} - ${texto(viagem.veiculo_modelo)}` : NAO_REGISTRADO],
    ['Motorista', texto(viagem.motorista_nome)],
  );
  if (!adm) {
    campos.push(
      ['Equipe', viagem.equipe_id ? `nº ${viagem.equipe_id}` : NAO_REGISTRADO],
      ['Ocupantes', viagem.capacidade_utilizada != null ? String(viagem.capacidade_utilizada) : NAO_REGISTRADO],
    );
  }
  campos.push(['Km inicial', km(viagem.km_inicial)], ['Km final', km(viagem.km_final)]);
  if (viagem.km_inicial != null && viagem.km_final != null) {
    campos.push(['Distância percorrida', km(Number(viagem.km_final) - Number(viagem.km_inicial))]);
  }

  return {
    titulo: `Ficha da ${adm ? 'viagem administrativa' : 'ordem SVO'} nº ${viagem.id}`,
    colunas: [
      { chave: 'campo', titulo: 'Campo', tipo: 'texto' },
      { chave: 'valor', titulo: 'Informação', tipo: 'texto' },
    ],
    linhas: campos.flatMap(([campo, valor]) => linhasDoCampo(campo, valor)),
    documento: 'ficha',
    notas: ['Resumo gerado a partir dos dados registrados no sistema; não substitui documentos oficiais.'],
  };
}

export const fichaViagemService = {
  async exportar(tipo: TipoOperacao, id: number, autor: AutorFicha): Promise<FichaViagemExportada> {
    const viagem = await buscarNoEscopo(tipo, id, autor);
    // Paradas só na operação administrativa; o endereço basta (sem coordenadas no papel).
    const paradas = tipo === 'ADMINISTRATIVA'
      ? await roteiroAdministrativoModel.listarParadasPorSolicitacao(viagem.solicitacao_id)
      : [];

    const conteudo = gerarPdf(montarFicha(viagem, paradas), { geradoEm: new Date() });

    await auditoriaModel.registrar({
      usuario_id: autor.id,
      acao: `EXPORTOU_FICHA_VIAGEM tipo=${tipo} id=${id} formato=pdf`,
      modulo: MODULOS_AUDITORIA.VIAGENS,
    });

    const prefixo = tipo === 'SVO' ? 'ordem-svo' : 'viagem-administrativa';
    return {
      nomeArquivo: `ficha-${prefixo}-${id}-${hojeNoFusoLocal()}.pdf`,
      contentType: 'application/pdf',
      conteudo,
    };
  },
};
