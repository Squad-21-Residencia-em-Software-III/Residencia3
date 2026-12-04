import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useFilaOffline } from '../../contexts/FilaOfflineContext';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { FilaOfflineProvider } from '../../contexts/FilaOfflineContext';
import { ApiError, tokenStorage } from '../../services/api/http';
import { authApi } from '../../services/api/authApi';
import { evidenciasOdometroApi } from '../../services/api/evidenciasOdometroApi';
import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import {
  listarItensDaConta,
  resetarEstadoInternoFilaDbParaTeste,
  salvarItemNaFila,
} from '../../services/offline/filaOfflineDb';
import { TTL_FILA_OFFLINE_MS } from '../../services/offline/filaOfflineTipos';
import { PERFIS, type Usuario } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import { ModalIniciarViagem } from '../../pages/viagens/ModalIniciarViagem';
import { BarraFilaOffline } from './BarraFilaOffline';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

function FilaPronta() {
  const fila = useFilaOffline();
  return fila.sessaoPronta?.() ? <span>Fila pronta para teste</span> : null;
}

const recursosOriginais = { ...RECURSOS_BACKEND };

const motoristaFrota: Usuario = {
  id: 10,
  nome: 'Carlos Motorista',
  email: 'carlos@fsph.se.gov.br',
  tipo_usuario: 'MOTORISTA',
  perfil: PERFIS.MOTORISTA_FROTA,
  ativo: true,
};

const viagemAdm = {
  id: 148,
  solicitacao_id: 501,
  tipo_operacao: 'ADMINISTRATIVA',
  origem: 'FSPH Capucho',
  destino: 'Hospital Regional',
  veiculo_id: 3,
  veiculo_modelo: 'Fiat Strada',
  veiculo_placa: 'QKN4E21',
  motorista_id: 9,
  motorista_nome: 'Carlos Motorista',
  km_inicial: null,
  status: 'AGENDADA',
} as unknown as Viagem;

describe('BarraFilaOffline, PainelFilaOffline e enfileiramento nos modais', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal(
      'navigator',
      Object.assign(Object.create(navigator), {
        locks: {
          request: async (_nome: string, _opcoes: object, callback: (lock: object) => unknown) =>
            callback({}),
        },
      }),
    );
    resetarEstadoInternoFilaDbParaTeste(true);
    Object.assign(RECURSOS_BACKEND, recursosOriginais, {
      gpsObrigatorio: false,
      emergenciaGps: false,
      capturaPeriodica: false,
      filaOffline: true,
    });
    tokenStorage.set('token-ui-teste');
    const semEvidencia = {
      id: null,
      situacao: 'PENDENTE',
      km: null,
      registrada_em: null,
      autor_nome: null,
      compartilhada: false,
      excecao: null,
      pode_baixar: false,
    } as const;
    vi.spyOn(evidenciasOdometroApi, 'consultar').mockResolvedValue({
      tipo_operacao: 'ADMINISTRATIVA',
      viagem_id: viagemAdm.id,
      veiculo_placa: viagemAdm.veiculo_placa,
      motorista_nome: viagemAdm.motorista_nome,
      saida: { ...semEvidencia, fase: 'SAIDA' },
      chegada: { ...semEvidencia, fase: 'CHEGADA' },
      fotos_disponiveis: false,
      fotos_obrigatorias: false,
    });
    vi.spyOn(marcoGpsApi, 'consultarPolitica').mockResolvedValue({
      versao: null,
      gpsObrigatorio: false,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.spyOn(authApi, 'me').mockRejectedValue(new ApiError('Rede sintética indisponível', 0));
    vi.mocked(useAuth).mockReturnValue({
      usuario: motoristaFrota,
      versaoSessao: 1,
      geracaoSessao: 'g_ui_teste',
      carregando: false,
      falhaVerificacaoSessao: null,
      temPerfil: (...perfis) => perfis.includes(motoristaFrota.perfil),
      login: vi.fn(),
      logout: vi.fn(),
    });
  });

  afterEach(() => {
    tokenStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.assign(RECURSOS_BACKEND, recursosOriginais);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  it.each([false, true])(
    'registra saída na fila e nunca usa o PATCH direto com online=%s',
    async (online) => {
      Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
      const onSalvar = vi.fn().mockResolvedValue(undefined);
      const { rerender } = render(
        <FilaOfflineProvider>
          <BarraFilaOffline />
          <FilaPronta />
          <ModalIniciarViagem
            viagem={viagemAdm}
            onClose={() =>
              rerender(
                <FilaOfflineProvider>
                  <BarraFilaOffline />
                </FilaOfflineProvider>,
              )
            }
            onSalvar={onSalvar}
          />
        </FilaOfflineProvider>,
      );

      await screen.findByText('Fila pronta para teste');
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /Confirmar Saída/i })).toBeEnabled(),
      );
      fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48210' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));

      // Nunca chama onSalvar online nem anuncia confirmação do servidor
      expect(await screen.findByText(/Salvo na fila offline/i)).toBeInTheDocument();
      expect(onSalvar).not.toHaveBeenCalled();

      if (online) {
        expect(await listarItensDaConta(10)).toMatchObject([{ tipo: 'INICIAR_VIAGEM' }]);
        return;
      }

      // BarraFilaOffline exibe a contagem e o atalho do modal abre o PainelFilaOffline
      expect(screen.getByText(/1 registro aguardando conexão/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Ver fila offline/i }));

      expect(
        await screen.findByRole('dialog', { name: /Fila de sincronização offline/i }),
      ).toBeInTheDocument();
      expect(screen.getByText(/Saída da viagem #148/i)).toBeInTheDocument();

      // Descarte exige confirmação inline
      fireEvent.click(screen.getByRole('button', { name: /Descartar/i }));
      expect(screen.getByText(/Confirmar descarte/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Sim, descartar/i }));

      await waitFor(async () => expect(await listarItensDaConta(10)).toEqual([]));
      expect(await screen.findByText(/Nenhum registro pendente/i)).toBeInTheDocument();
    },
  );

  it('exibe alerta de atenção na BarraFilaOffline e botão de limpar expirados no painel', async () => {
    const agora = Date.now();
    await salvarItemNaFila({
      id: 'exp-1',
      sequencia: 0,
      contaId: 10,
      perfil: PERFIS.MOTORISTA_FROTA,
      grupoCausal: 'ADMINISTRATIVA:99',
      chaveDeduplicacao: 'SAIDA:ADMINISTRATIVA:99',
      tipo: 'INICIAR_VIAGEM',
      resumo: 'Saída da viagem #99',
      ocorridoEm: new Date(agora - TTL_FILA_OFFLINE_MS - 5_000).toISOString(),
      criadoEm: agora - TTL_FILA_OFFLINE_MS - 5_000,
      expiraEm: agora - 5_000,
      status: 'EXPIRADO',
      tentativas: 0,
      proximoEnvioEm: null,
      ultimoErro: { codigo: 'TTL_24H_EXPIRADO', mensagem: 'Janela de 24 horas vencida.' },
      payload: {
        tipo: 'INICIAR_VIAGEM',
        dados: {
          viagem: {
            id: 99,
            tipo_operacao: 'ADMINISTRATIVA',
            solicitacao_id: 400,
            veiculo_id: 2,
            motorista_id: 9,
            status: 'AGENDADA',
          },
          kmInicial: 500,
        },
      },
    });

    render(
      <FilaOfflineProvider>
        <BarraFilaOffline />
      </FilaOfflineProvider>,
    );

    expect(await screen.findByText(/precisa de atenção/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Revisar fila/i }));
    expect(await screen.findByText(/Expirado \(> 24 h\)/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Limpar expirados \(1\)/i }));
    await waitFor(async () => expect(await listarItensDaConta(10)).toEqual([]));
  });

  it('preserva o fluxo legado sem enfileirar quando a flag filaOffline está desligada', async () => {
    RECURSOS_BACKEND.filaOffline = false;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const onSalvar = vi.fn().mockResolvedValue(undefined);

    render(
      <FilaOfflineProvider>
        <BarraFilaOffline />
        <ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />
      </FilaOfflineProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Confirmar Saída/i })).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48210' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(48210));
    expect(await listarItensDaConta(10)).toEqual([]);
  });
});
