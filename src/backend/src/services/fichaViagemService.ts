import { db } from '../config/database';
import type { Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { hojeNoFusoLocal, partesNoFusoLocal } from '../exportadores/formatacao';
import { gerarPdf } from '../exportadores/pdfExportador';
import type { TabelaExportavel } from '../exportadores/tipos';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { roteiroAdministrativoModel } from '../models/roteiroAdministrativoModel';
import { viagemModel, type StatusViagem, type ViagemDetalhada } from '../models/viagemModel';
import type { TipoOperacao } from '../validators/viagemSchemas';
import {
  carregarAutorizacao,
  concessaoDaOperacao,
  operacaoDaFrota,
  vinculacaoUnidadeSvo,
  type AutorizacaoAtual,
} from './autorizacaoService';

export interface AutorFicha {
  id: number;
  perfil: Perfil;
  autorizacao?: AutorizacaoAtual;
}

export interface FichaViagemExportada {
  nomeArquivo: string;
  contentType: string;
  conteudo: Buffer;
}

const NAO_REGISTRADO = 'Não registrado';
// Na ficha, textos extensos são divididos em blocos legíveis de continuação sem corte por reticências.
const MAX_CARACTERES_POR_LINHA = 600;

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

// Autorização centralizada + titularidade: fora da titularidade a viagem "não existe" para alcance VINCULADO.
async function buscarNoEscopo(tipo: TipoOperacao, id: number, autor: AutorFicha) {
  const autorizacao = autor.autorizacao ?? await carregarAutorizacao(autor.id, db);
  const operacao = operacaoDaFrota(tipo);
  if (!operacao) throw new AppError('Você não tem permissão para esta viagem', 403);
  const concessao = concessaoDaOperacao(autorizacao, 'viagens.consultar', operacao);
  if (!concessao) throw new AppError('Você não tem permissão para esta viagem', 403);
  if (operacao === 'SVO' && concessao.alcance === 'UNIDADES') {
    const associado = await vinculacaoUnidadeSvo(autorizacao, db);
    if (!associado) {
      throw new AppError('Você não tem permissão para esta viagem', 403);
    }
  }

  const viagem = await viagemModel.buscarPorId(tipo, id);
  if (!viagem) throw new AppError('Viagem não encontrada', 404);

  if (concessao.alcance === 'VINCULADO') {
    const vinculado = await db('motoristas').where({ id: viagem.motorista_id, usuario_id: autor.id }).first('id');
    if (!vinculado) throw new AppError('Viagem não encontrada', 404);
  }
  return viagem;
}

export interface ComplementoFichaSvo {
  equipeNome: string | null;
  integrantesNomes: string[];
  capacidadeMaximaCorpos: number | null;
  lotacaoCabine: number | null;
  deslocamentoId: number | null;
}

function plural(valor: number, singular: string, pluralStr: string): string {
  return `${valor} ${valor === 1 ? singular : pluralStr}`;
}

type EntradaFicha = { secao: string } | { campo: string; valor: string };

function linhasDaEntrada(entrada: EntradaFicha): Record<string, unknown>[] {
  if ('secao' in entrada) {
    return [{ campo: entrada.secao, valor: '', __secao: true }];
  }
  return linhasDoCampo(entrada.campo, entrada.valor);
}

export function montarFicha(
  viagem: ViagemDetalhada,
  paradas: Array<{ ordem: number; endereco: string; estado: string }>,
  complemento?: ComplementoFichaSvo,
): TabelaExportavel {
  const adm = viagem.tipo_operacao === 'ADMINISTRATIVA';
  const entradas: EntradaFicha[] = [
    { secao: 'Identificação' },
    { campo: 'Operação', valor: adm ? 'Viagem administrativa' : 'Ordem de coleta SVO' },
    { campo: adm ? 'Viagem' : 'Ordem SVO', valor: `nº ${viagem.id}` },
    {
      campo: 'Solicitação vinculada',
      valor: viagem.solicitacao_id ? `nº ${viagem.solicitacao_id}` : NAO_REGISTRADO,
    },
  ];

  if (!adm) {
    entradas.push({
      campo: 'Deslocamento físico',
      valor: complemento?.deslocamentoId
        ? `nº ${complemento.deslocamentoId}`
        : 'Ordem individual (sem deslocamento físico vinculado)',
    });
  }

  entradas.push(
    { campo: 'Situação', valor: ROTULO_STATUS[viagem.status] ?? viagem.status },
    { campo: adm ? 'Solicitante' : 'Registrado por', valor: texto(viagem.solicitante_nome) },
  );

  if (adm) {
    entradas.push({ secao: 'Itinerário e finalidade' }, { campo: 'Origem', valor: texto(viagem.origem) });
    paradas.forEach((parada) => {
      entradas.push({
        campo: `Parada ${parada.ordem}`,
        valor: `${texto(parada.endereco)} (${ROTULO_PARADA[parada.estado] ?? parada.estado})`,
      });
    });
    entradas.push(
      { campo: 'Destino', valor: texto(viagem.destino) },
      { campo: 'Finalidade', valor: texto(viagem.finalidade) },
    );
    if (viagem.material_sensivel === true) {
      entradas.push({ campo: 'Material sensível', valor: 'Sim' });
    }
  } else {
    entradas.push(
      { secao: 'Local da ocorrência' },
      { campo: 'Local da ocorrência', valor: texto(viagem.destino) },
    );
  }

  entradas.push(
    { secao: 'Datas e horários' },
    { campo: 'Início previsto', valor: dataHora(viagem.inicio_previsto) },
    { campo: 'Fim previsto', valor: dataHora(viagem.fim_previsto) },
    { campo: 'Saída efetiva', valor: dataHora(viagem.data_hora_efetiva_saida) },
    {
      campo: adm ? 'Chegada efetiva' : 'Conclusão efetiva',
      valor: dataHora(viagem.data_hora_efetiva_chegada),
    },
    { secao: adm ? 'Veículo e motorista' : 'Veículo, equipe e capacidade' },
    {
      campo: 'Veículo',
      valor: viagem.veiculo_placa ? `${viagem.veiculo_placa} - ${texto(viagem.veiculo_modelo)}` : NAO_REGISTRADO,
    },
    { campo: 'Motorista', valor: texto(viagem.motorista_nome) },
  );

  if (!adm) {
    const equipeTexto = viagem.equipe_id
      ? complemento?.equipeNome
        ? `${texto(complemento.equipeNome)} (nº ${viagem.equipe_id})`
        : `nº ${viagem.equipe_id}`
      : NAO_REGISTRADO;

    entradas.push(
      { campo: 'Equipe SVO', valor: equipeTexto },
      {
        campo: 'Integrantes da equipe SVO',
        valor: complemento?.integrantesNomes.length
          ? complemento.integrantesNomes.join(', ')
          : NAO_REGISTRADO,
      },
      {
        campo: 'Lotação da cabine',
        valor:
          complemento?.lotacaoCabine != null
            ? `${plural(complemento.lotacaoCabine, 'lugar', 'lugares')} (inclui motorista)`
            : NAO_REGISTRADO,
      },
      {
        campo: 'Capacidade utilizada (corpos na ordem)',
        valor:
          viagem.capacidade_utilizada != null
            ? plural(viagem.capacidade_utilizada, 'corpo', 'corpos')
            : NAO_REGISTRADO,
      },
      {
        campo: 'Capacidade do veículo (corpos)',
        valor:
          complemento?.capacidadeMaximaCorpos != null
            ? `Até ${plural(complemento.capacidadeMaximaCorpos, 'corpo', 'corpos')}`
            : NAO_REGISTRADO,
      },
    );
  }

  entradas.push(
    { secao: 'Quilometragem' },
    { campo: 'Km inicial', valor: km(viagem.km_inicial) },
    { campo: 'Km final', valor: km(viagem.km_final) },
  );
  if (viagem.km_inicial != null && viagem.km_final != null) {
    entradas.push({
      campo: 'Distância percorrida',
      valor: km(Number(viagem.km_final) - Number(viagem.km_inicial)),
    });
  }

  return {
    titulo: `Ficha da ${adm ? 'viagem administrativa' : 'ordem SVO'} nº ${viagem.id}`,
    colunas: [
      { chave: 'campo', titulo: 'Campo', tipo: 'texto' },
      { chave: 'valor', titulo: 'Informação', tipo: 'texto' },
    ],
    linhas: entradas.flatMap(linhasDaEntrada),
    documento: 'ficha',
    notas: ['Resumo gerado a partir dos dados registrados no sistema; não substitui documentos oficiais.'],
  };
}

export const fichaViagemService = {
  async exportar(tipo: TipoOperacao, id: number, autor: AutorFicha): Promise<FichaViagemExportada> {
    const viagem = await buscarNoEscopo(tipo, id, autor);
    // Paradas só na operação administrativa; o endereço basta (sem coordenadas no papel).
    const [paradas, complemento] = await Promise.all([
      tipo === 'ADMINISTRATIVA' && viagem.solicitacao_id
        ? roteiroAdministrativoModel.listarParadasPorSolicitacao(viagem.solicitacao_id)
        : Promise.resolve([]),
      tipo === 'SVO'
        ? viagemModel.buscarComplementoFichaSvo(viagem.id, viagem.veiculo_id ?? null, viagem.equipe_id ?? null)
        : Promise.resolve(undefined),
    ]);

    const conteudo = gerarPdf(montarFicha(viagem, paradas, complemento), { geradoEm: new Date() });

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
