import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../contexts/AuthContext';
import { RotaComPermissao, RotaProtegida } from './guards';
import TriagemSvoPage from '../pages/TriagemSvoPage';
import { ModalRealocacaoClasse } from '../pages/classesAcesso/ModalRealocacaoClasse';
import { authApi } from '../services/api/authApi';
import { solicitacoesSvoApi } from '../services/api/solicitacoesSvoApi';
import { classesAcessoApi } from '../services/api/classesAcessoApi';
import { EVENTO_AUTORIZACAO_REVALIDAR } from '../services/api/http';
import type { AutorizacaoEfetiva } from '../types/classesAcesso';
import { assinaturaAutorizacaoEfetiva } from '../utils/permissoes';

vi.mock('../hooks/useVinculoPush', () => ({
  useVinculoPush: vi.fn(),
  encerrarPushAoSair: vi.fn(async () => undefined),
}));

vi.mock('../contexts/NotificacoesContext', () => ({
  useMarcarReferenciaLida: vi.fn(),
}));

vi.mock('../services/api/authApi', () => ({
  authApi: {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(async () => undefined),
    me: vi.fn(),
    autorizacao: vi.fn(),
    alterarSenha: vi.fn(),
  },
}));

vi.mock('../services/api/solicitacoesSvoApi', () => ({
  solicitacoesSvoApi: {
    listar: vi.fn(),
  },
}));

vi.mock('../services/api/classesAcessoApi', () => ({
  classesAcessoApi: {
    impacto: vi.fn(),
    atribuir: vi.fn(),
    alterarEstado: vi.fn(),
  },
}));

const authComAssociacaoSvo: AutorizacaoEfetiva = {
  modo: 'RBAC_DINAMICO',
  versao_autorizacao: 1,
  classe: {
    id: 40,
    nome: 'Operador Combinado SVO',
    codigo_legado: null,
    versao_permissoes: 1,
    protegida: false,
  },
  operacoes: ['ADM', 'SVO'],
  associado_svo: true,
  capacidades: [
    { codigo: 'solicitacoes_svo.consultar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
    { codigo: 'solicitacoes_svo.criar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false },
  ],
  condicionadas: [],
};

// Mesma classe, mesmas versões — apenas a associação SVO foi removida pelo administrador!
const authSemAssociacaoSvo: AutorizacaoEfetiva = {
  ...authComAssociacaoSvo,
  operacoes: ['ADM'],
  associado_svo: false,
  capacidades: [],
  condicionadas: [
    { codigo: 'solicitacoes_svo.consultar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false, motivo: 'UNIDADE_NAO_ASSOCIADA' },
    { codigo: 'solicitacoes_svo.criar', modulo: 'solicitacoes_svo', operacao: 'SVO', alcance: 'UNIDADES', reservada: false, motivo: 'UNIDADE_NAO_ASSOCIADA' },
  ],
};

describe('D51 — Perda de associação SVO, descarte de dados e respostas atrasadas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(authApi.refresh).mockResolvedValue({
      token: 'token-d51',
      tipo: 'Bearer',
      expiraEm: '15m',
      versaoAutorizacao: 1,
      usuario: {
        id: 77,
        nome: 'Operador SVO',
        email: 'operador.svo@exemplo.invalid',
        perfil: 'PERSONALIZADO',
        tipo_usuario: 'PERSONALIZADO',
        ativo: true,
        perfil_acesso_id: 40,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('remove dados SVO exibidos, redireciona para /403 e descarta resposta atrasada ao perder associação SVO', async () => {
    let resolverAtrasada!: (valor: {
      dados: Array<{
        id: number;
        canal_origem: 'INTERNA';
        dados_solicitante: string;
        local_ocorrencia: string;
        status: 'EM_TRIAGEM';
        criado_em: string;
      }>;
      paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
    }) => void;

    vi.mocked(authApi.autorizacao)
      .mockResolvedValueOnce(authComAssociacaoSvo)
      .mockResolvedValueOnce(authSemAssociacaoSvo);

    vi.mocked(solicitacoesSvoApi.listar)
      .mockResolvedValueOnce({
        dados: [
          {
            id: 501,
            canal_origem: 'INTERNA',
            dados_solicitante: 'Unidade Hospitalar Restrita',
            local_ocorrencia: 'Ala Reservada SVO',
            status: 'EM_TRIAGEM',
            criado_em: '2026-12-07T08:00:00Z',
          } as never,
        ],
        paginacao: { pagina: 1, limite: 20, total: 1, totalPaginas: 1 },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolverAtrasada = resolve as typeof resolverAtrasada;
          }),
      );

    render(
      <MemoryRouter initialEntries={['/triagem-svo']}>
        <AuthProvider pathname="/triagem-svo">
          <Routes>
            <Route element={<RotaProtegida />}>
              <Route element={<RotaComPermissao permissao="triagemSvo.acessar" />}>
                <Route path="/triagem-svo" element={<TriagemSvoPage />} />
              </Route>
              <Route path="/403" element={<div>Acesso negado 403</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    // 1. Tela SVO carregada com dados protegidos visíveis
    expect((await screen.findAllByText('Ala Reservada SVO')).length).toBeGreaterThan(0);

    // 2. Dispara uma atualização que ficará em voo (simula resposta atrasada)
    fireEvent.click(screen.getByRole('button', { name: /Atualizar/i }));
    await waitFor(() => expect(solicitacoesSvoApi.listar).toHaveBeenCalledTimes(2));

    // 3. Administrador remove associação SVO e usuário sofre 403 / revalidação D51 (após throttle mínimo)
    const agoraOriginal = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => agoraOriginal() + 10_000);
    act(() => {
      window.dispatchEvent(new Event(EVENTO_AUTORIZACAO_REVALIDAR));
    });

    // 4. Competência efetiva atualizada -> redireciona para /403 e descarta dados SVO da tela
    expect(await screen.findByText('Acesso negado 403')).toBeInTheDocument();
    expect(screen.queryByText('Ala Reservada SVO')).not.toBeInTheDocument();

    // 5. Resposta atrasada chega depois da revogação -> NÃO restaura nenhum dado SVO!
    await act(async () => {
      resolverAtrasada({
        dados: [
          {
            id: 502,
            canal_origem: 'INTERNA',
            dados_solicitante: 'Dado Atrasado Que Nao Pode Aparecer',
            local_ocorrencia: 'Local Restrito',
            status: 'EM_TRIAGEM',
            criado_em: '2026-12-07T08:05:00Z',
          },
        ],
        paginacao: { pagina: 1, limite: 20, total: 1, totalPaginas: 1 },
      });
    });

    expect(screen.queryByText('Local Restrito')).not.toBeInTheDocument();
    expect(screen.queryByText('Dado Atrasado Que Nao Pode Aparecer')).not.toBeInTheDocument();
    expect(screen.getByText('Acesso negado 403')).toBeInTheDocument();
  });

  it('assinatura efetiva muda com perda de associação SVO mas não muda com renomeação cosmética', () => {
    const renomeada: AutorizacaoEfetiva = {
      ...authComAssociacaoSvo,
      classe: { ...authComAssociacaoSvo.classe, nome: 'Nome Cosmético Novo' },
    };
    expect(assinaturaAutorizacaoEfetiva(authComAssociacaoSvo)).toBe(assinaturaAutorizacaoEfetiva(renomeada));
    expect(assinaturaAutorizacaoEfetiva(authComAssociacaoSvo)).not.toBe(
      assinaturaAutorizacaoEfetiva(authSemAssociacaoSvo),
    );
  });
});

describe('SCRUM-419 — ModalRealocacaoClasse não afirma ausência de vínculos antes de confirmação', () => {
  const classe = {
    id: 10,
    codigo_legado: null,
    nome: 'Classe Teste',
    estado: 'ATIVO' as const,
    protegida: false,
    personalizada: true,
    concessoes_visiveis: true,
    usuarios_vinculados: 1,
    acoes: {
      consultar: true,
      editar: true,
      renomear: false,
      duplicar: true,
      arquivar: false,
      atribuir: true,
      administrar_delegacao: false,
    },
  };

  it('mantém arquivamento bloqueado durante carregamento e em caso de erro da API', async () => {
    vi.mocked(classesAcessoApi.impacto).mockReturnValueOnce(new Promise(() => undefined));

    const { unmount } = render(
      <ModalRealocacaoClasse
        classe={classe}
        estadoAlvo="ARQUIVADO"
        classesDestino={[]}
        podeAtribuir
        onClose={vi.fn()}
        onAtualizado={vi.fn()}
      />,
    );

    expect(screen.getByText(/Consultando contas vinculadas/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nenhuma conta vinculada restante/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmar arquivamento/i })).not.toBeInTheDocument();
    unmount();

    vi.mocked(classesAcessoApi.impacto).mockRejectedValueOnce(new Error('Falha de rede'));
    render(
      <ModalRealocacaoClasse
        classe={classe}
        estadoAlvo="ARQUIVADO"
        classesDestino={[]}
        podeAtribuir
        onClose={vi.fn()}
        onAtualizado={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Falha de rede/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nenhuma conta vinculada restante/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmar arquivamento/i })).not.toBeInTheDocument();
  });
});
