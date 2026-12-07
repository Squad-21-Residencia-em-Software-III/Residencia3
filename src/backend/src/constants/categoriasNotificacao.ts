import { PERFIS, type Perfil } from './perfis';

/**
 * Categorias de alerta no aparelho (SCRUM-237), na ordem mostrada nas preferências. `codigo` é o mesmo de
 * `preferencias_notificacao.categoria` e de `publicarNotificacao({ push: { categoria } })`. Cada perfil só vê
 * e só recebe as suas: a regra é conferida na escolha e de novo na hora do envio (o perfil pode mudar).
 */
export interface CategoriaPush {
  codigo: string;
  titulo: string;
  descricao: string;
  perfis: readonly Perfil[];
}

const { ADMINISTRADOR, SOLICITANTE, GESTOR_FROTA, MOTORISTA_FROTA, GESTOR_SVO, MOTORISTA_SVO, INTEGRANTE_SVO } = PERFIS;

export const CATALOGO_CATEGORIAS_PUSH: readonly CategoriaPush[] = [
  {
    codigo: 'SOLICITACOES',
    titulo: 'Solicitações',
    descricao: 'Nova solicitação, aprovação, recusa e expiração.',
    perfis: [SOLICITANTE, GESTOR_FROTA, ADMINISTRADOR, GESTOR_SVO],
  },
  {
    codigo: 'VIAGENS',
    titulo: 'Viagens',
    descricao: 'Agendamento, mudança e cancelamento.',
    perfis: [SOLICITANTE, GESTOR_FROTA, MOTORISTA_FROTA],
  },
  {
    codigo: 'ODOMETRO',
    titulo: 'Odômetro',
    descricao: 'Pendências e exceções no registro do odômetro.',
    perfis: [GESTOR_FROTA, MOTORISTA_FROTA, ADMINISTRADOR],
  },
  {
    codigo: 'SVO',
    titulo: 'SVO',
    descricao: 'Ordens, designações e atrasos do SVO.',
    perfis: [GESTOR_SVO, MOTORISTA_SVO, INTEGRANTE_SVO, ADMINISTRADOR],
  },
];

export function categoriasDoPerfil(perfil: string): CategoriaPush[] {
  return CATALOGO_CATEGORIAS_PUSH.filter((categoria) => (categoria.perfis as readonly string[]).includes(perfil));
}

export function categoriaPermitida(perfil: string, codigo: string): boolean {
  return categoriasDoPerfil(perfil).some((categoria) => categoria.codigo === codigo);
}

interface AutorizacaoParaCategorias {
  codigoLegado: string | null;
  concessoes: readonly { codigo: string; modulo: string; operacao: string }[];
}

function temConcessaoDaCategoria(autorizacao: AutorizacaoParaCategorias, codigo: string): boolean {
  const c = autorizacao.concessoes;
  if (codigo === 'SOLICITACOES') {
    return c.some((g) => g.operacao === 'ADM' && (g.codigo === 'solicitacoes_adm.criar' || g.codigo === 'solicitacoes_adm.aprovar'));
  }
  if (codigo === 'VIAGENS') {
    return c.some((g) => g.operacao === 'ADM' && (g.modulo === 'viagens' || g.codigo === 'solicitacoes_adm.criar'));
  }
  if (codigo === 'ODOMETRO') {
    return c.some((g) => g.operacao === 'ADM' && g.modulo === 'odometro');
  }
  if (codigo === 'SVO') {
    return c.some((g) => g.operacao === 'SVO');
  }
  return false;
}

/**
 * Categorias push efetivamente acessíveis pela classe do usuário (SCRUM-418 / D45):
 * - Classes personalizadas derivam diretamente das concessões da classe.
 * - Classes predefinidas conservam a equivalência dos 7 perfis legados enquanto mantiverem
 *   a concessão correspondente e passam a incluir novas categorias caso sejam editadas.
 */
export function categoriasDaAutorizacao(autorizacao: AutorizacaoParaCategorias): CategoriaPush[] {
  return CATALOGO_CATEGORIAS_PUSH.filter((categoria) => {
    if (!temConcessaoDaCategoria(autorizacao, categoria.codigo)) return false;
    if (autorizacao.codigoLegado) {
      // Na equivalência legada, Admin e Gestor SVO não exibem VIAGENS a menos que editados fora do padrão;
      // se o código legado já incluía a categoria, mantém; para novas combinações (ex.: Gestor Frota ganhando SVO), libera.
      if (categoria.codigo === 'VIAGENS' && (autorizacao.codigoLegado === ADMINISTRADOR || autorizacao.codigoLegado === GESTOR_SVO)) {
        return false;
      }
    }
    return true;
  });
}

export function categoriaPermitidaNaAutorizacao(autorizacao: AutorizacaoParaCategorias, codigo: string): boolean {
  return categoriasDaAutorizacao(autorizacao).some((categoria) => categoria.codigo === codigo);
}
