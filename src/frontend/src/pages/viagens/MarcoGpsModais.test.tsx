import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { evidenciasOdometroApi } from '../../services/api/evidenciasOdometroApi';
import { ApiError } from '../../services/api/http';
import {
  marcoGpsApi,
  type EmergenciaGpsPendente,
  type PedidoDispensaGps,
} from '../../services/api/marcoGpsApi';
import { roteiroAdministrativoApi } from '../../services/api/roteiroAdministrativoApi';
import { PERFIS, type Usuario } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import { capturarPosicaoOperacional, criarErroGps } from '../../utils/geolocalizacaoOperacional';
import { ModalChegadaLocalSvo } from './ModalChegadaLocalSvo';
import { ModalExcecoesOdometro } from './ModalExcecoesOdometro';
import { ModalFinalizarViagem } from './ModalFinalizarViagem';
import { ModalIniciarViagem } from './ModalIniciarViagem';
import type { ContextoReconciliacaoOperacao } from './useMarcoGps';
import { SecaoDispensasGpsGestor } from './SecaoDispensasGpsGestor';

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../services/api/evidenciasOdometroApi', () => ({
  evidenciasOdometroApi: {
    enviar: vi.fn(),
    consultar: vi.fn(),
    arquivo: vi.fn(),
    solicitarExcecao: vi.fn(),
    listarExcecoes: vi.fn(),
    decidirExcecao: vi.fn(),
  },
}));

vi.mock('../../services/api/marcoGpsApi', async () => {
  const atual = await vi.importActual<typeof import('../../services/api/marcoGpsApi')>(
    '../../services/api/marcoGpsApi',
  );
  return {
    ...atual,
    marcoGpsApi: {
      consultarPolitica: vi.fn(),
      solicitarDispensa: vi.fn(),
      consultarDispensas: vi.fn(),
      decidirDispensa: vi.fn(),
      revogarDispensa: vi.fn(),
      listarEmergencias: vi.fn(),
      decidirEmergencia: vi.fn(),
    },
  };
});

vi.mock('../../utils/geolocalizacaoOperacional', async () => {
  const atual = await vi.importActual<typeof import('../../utils/geolocalizacaoOperacional')>(
    '../../utils/geolocalizacaoOperacional',
  );
  return {
    ...atual,
    capturarPosicaoOperacional: vi.fn(),
  };
});

vi.mock('../../hooks/useRoteiroSvoPorOrdem', () => ({
  useRoteiroSvoPorOrdem: () => ({
    dados: null,
    carregando: false,
    erro: null,
    recarregar: vi.fn(),
  }),
}));

vi.mock('../../services/api/roteiroAdministrativoApi', () => ({
  roteiroAdministrativoApi: {
    consultar: vi.fn(),
  },
}));

const recursosOriginais = { ...RECURSOS_BACKEND };

const motoristaFrota: Usuario = {
  id: 10,
  nome: 'Carlos Motorista',
  email: 'carlos@fsph.se.gov.br',
  tipo_usuario: 'MOTORISTA',
  perfil: PERFIS.MOTORISTA_FROTA,
  ativo: true,
};

const motoristaSvo: Usuario = {
  id: 11,
  nome: 'Paulo SVO',
  email: 'paulo@fsph.se.gov.br',
  tipo_usuario: 'MOTORISTA',
  perfil: PERFIS.MOTORISTA_SVO,
  ativo: true,
};

const gestorFrota: Usuario = {
  id: 2,
  nome: 'Ana Gestora',
  email: 'ana@fsph.se.gov.br',
  tipo_usuario: 'GESTOR_FROTA',
  perfil: PERFIS.GESTOR_FROTA,
  ativo: true,
};

const viagemAdm = {
  id: 148,
  tipo_operacao: 'ADMINISTRATIVA',
  origem: 'FSPH Capucho',
  destino: 'Hospital Regional',
  veiculo_modelo: 'Fiat Strada',
  veiculo_placa: 'QKN4E21',
  motorista_nome: 'Carlos Motorista',
  km_inicial: 48210,
  status: 'AGENDADA',
} as unknown as Viagem;

const coletaSvo = {
  id: 312,
  tipo_operacao: 'SVO',
  origem: 'Av. Hermes Fontes, 920',
  destino: 'Sede SVO',
  veiculo_modelo: 'Fiorino',
  veiculo_placa: 'SVO1A22',
  motorista_nome: 'Paulo SVO',
  km_inicial: 12000,
  status: 'EM_ANDAMENTO',
} as unknown as Viagem;

function simularUsuario(usuario: Usuario, versaoSessao = 1) {
  vi.mocked(useAuth).mockReturnValue({
    usuario,
    versaoSessao,
    carregando: false,
    falhaVerificacaoSessao: null,
    temPerfil: (...perfis) => perfis.includes(usuario.perfil),
    login: vi.fn(),
    logout: vi.fn(),
  });
}

describe('GPS obrigatório e exceções nos modais operacionais', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.assign(RECURSOS_BACKEND, recursosOriginais, {
      gpsObrigatorio: true,
      emergenciaGps: false,
    });
    simularUsuario(motoristaFrota);
    const semFoto = { situacao: 'PENDENTE' } as const;
    vi.mocked(evidenciasOdometroApi.consultar).mockResolvedValue({
      tipo_operacao: 'ADMINISTRATIVA', viagem_id: viagemAdm.id, veiculo_placa: 'ABC1D23', motorista_nome: 'Motorista',
      saida: { ...semFoto, fase: 'SAIDA', id: null, km: null, registrada_em: null, autor_nome: null, compartilhada: false, excecao: null, pode_baixar: false },
      chegada: { ...semFoto, fase: 'CHEGADA', id: null, km: null, registrada_em: null, autor_nome: null, compartilhada: false, excecao: null, pode_baixar: false },
      fotos_disponiveis: false, fotos_obrigatorias: false,
    });
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 1,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([]);
    vi.mocked(capturarPosicaoOperacional).mockResolvedValue({
      latitude: -10.911104,
      longitude: -37.071682,
      precisaoMetros: 20,
      capturadoEm: '2026-12-02T21:00:00.000Z',
    });
  });

  afterEach(() => {
    Object.assign(RECURSOS_BACKEND, recursosOriginais);
  });

  it('com flag gpsObrigatorio desligada não consulta política nem captura GPS', async () => {
    RECURSOS_BACKEND.gpsObrigatorio = false;
    RECURSOS_BACKEND.filaOffline = false;
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/), { target: { value: '48210' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Confirmar Saída/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledWith(48210));
    expect(marcoGpsApi.consultarPolitica).not.toHaveBeenCalled();
    expect(capturarPosicaoOperacional).not.toHaveBeenCalled();
  });

  it('motorista captura baixa precisão (> 150 m) com alerta sem bloquear, pode recapturar e mantém mesma chave em retry após 503', async () => {
    vi.mocked(capturarPosicaoOperacional)
      .mockResolvedValueOnce({
        latitude: -10.912,
        longitude: -37.07,
        precisaoMetros: 240,
        capturadoEm: '2026-12-02T21:00:00.000Z',
      })
      .mockResolvedValueOnce({
        latitude: -10.911104,
        longitude: -37.071682,
        precisaoMetros: 15,
        capturadoEm: '2026-12-02T21:01:00.000Z',
      });
    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Servidor indisponível', 503))
      .mockResolvedValueOnce(undefined);

    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    expect(await screen.findByText(/Precisão acima de 150 m/i)).toBeInTheDocument();
    expect(screen.getByTestId('gps-latitude')).toHaveTextContent('-10.912000');

    // Recaptura antes de confirmar
    fireEvent.click(screen.getByRole('button', { name: /Capturar novamente/i }));
    expect(await screen.findByText(/Precisão 15 m/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/), { target: { value: '48210' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));
    expect(await screen.findByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();

    // Retry após 503 reutiliza exatamente a mesma chave UUID de idempotência
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(2));

    const marco1 = onSalvar.mock.calls[0]![2];
    const marco2 = onSalvar.mock.calls[1]![2];
    expect(marco1.chave).toBe(marco2.chave);
    expect(marco1.evidencia).toEqual({
      origem: 'GPS',
      gps: {
        latitude: -10.911104,
        longitude: -37.071682,
        precisaoMetros: 15,
        capturadoEm: '2026-12-02T21:01:00.000Z',
      },
    });
  });

  it('permissão negada permite pedir dispensa independente de GPS, atualizar após aprovação e confirmar sem coordenadas', async () => {
    vi.mocked(capturarPosicaoOperacional).mockRejectedValue(criarErroGps('SEM_PERMISSAO'));
    vi.mocked(marcoGpsApi.solicitarDispensa).mockResolvedValueOnce({
      id: 40,
      status: 'PENDENTE',
      motivo: 'Sem GPS no subsolo',
      justificativa: null,
      autorizacaoId: null,
      excecaoFotoId: null,
      revogada: false,
      expiraEm: null,
      criadoEm: null,
    });
    vi.mocked(marcoGpsApi.consultarDispensas)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 40,
          status: 'APROVADA',
          motivo: 'Sem GPS no subsolo',
          justificativa: 'Autorizado',
          autorizacaoId: 91,
          excecaoFotoId: null,
          revogada: false,
          expiraEm: '2099-12-03T12:00:00.000Z',
          criadoEm: null,
        },
      ]);

    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    expect(await screen.findByText(/Localização GPS indisponível/i)).toBeInTheDocument();
    expect(screen.getByText(/Permissão negada/i)).toBeInTheDocument();

    // Tenta confirmar sem GPS nem dispensa -> bloqueia
    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/), { target: { value: '48210' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));
    expect(
      await screen.findByText(/Capture a localização GPS ou aguarde uma dispensa/i),
    ).toBeInTheDocument();
    expect(onSalvar).not.toHaveBeenCalled();

    // Solicita dispensa de GPS
    fireEvent.change(screen.getByLabelText(/Motivo da dispensa de GPS/i), {
      target: { value: 'Sem GPS no subsolo' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Enviar pedido de dispensa de GPS/i }));
    expect(await screen.findByText(/Pedido de dispensa de GPS em análise/i)).toBeInTheDocument();

    // Atualiza após gestor aprovar
    fireEvent.click(screen.getByRole('button', { name: /Atualizar status da dispensa/i }));
    expect(await screen.findByText(/Dispensa de GPS autorizada/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(1));
    expect(onSalvar.mock.calls[0]![2].evidencia).toEqual({
      origem: 'DISPENSA',
      autorizacaoId: 91,
    });
  });

  it('gestor/admin nunca chama geolocation e exige justificativa REGISTRO_ADMINISTRATIVO', async () => {
    simularUsuario(gestorFrota);
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    expect(await screen.findByText(/Registro administrativo do marco/i)).toBeInTheDocument();
    expect(capturarPosicaoOperacional).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/), { target: { value: '48210' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));
    expect(
      await screen.findByText(/Informe a justificativa do registro administrativo/i),
    ).toBeInTheDocument();
    expect(onSalvar).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Justificativa do registro administrativo/i), {
      target: { value: 'Conferência presencial no pátio da FSPH' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/ }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(1));
    expect(onSalvar.mock.calls[0]![2].evidencia).toEqual({
      origem: 'REGISTRO_ADMINISTRATIVO',
      motivo: 'Conferência presencial no pátio da FSPH',
    });
  });

  it('emergência só aparece quando flag emergenciaGps está ligada e exige motivo obrigatório', async () => {
    RECURSOS_BACKEND.emergenciaGps = true;
    vi.mocked(capturarPosicaoOperacional).mockRejectedValue(criarErroGps('TEMPO_ESGOTADO'));
    const onSalvar = vi.fn().mockResolvedValue(undefined);

    render(<ModalFinalizarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    const btnEmergencia = await screen.findByRole('button', { name: /Registrar emergência/i });
    fireEvent.click(btnEmergencia);
    expect(screen.getByText(/Exceção emergencial sem GPS/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Odômetro Final/), { target: { value: '48300' } });
    fireEvent.change(screen.getByLabelText(/Motivo obrigatório da emergência/i), {
      target: { value: 'Zona rural sem sinal GPS após duas tentativas' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Chegada e Concluir/i }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(1));
    expect(onSalvar.mock.calls[0]![2].evidencia).toEqual({
      origem: 'EMERGENCIA',
      motivo: 'Zona rural sem sinal GPS após duas tentativas',
    });
  });

  it('ModalChegadaLocalSvo confirma chegada SVO enviando marco_gps com deslocamentoId', async () => {
    simularUsuario(motoristaSvo);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: 77,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
    const onConfirmar = vi.fn().mockResolvedValue(undefined);

    render(
      <ModalChegadaLocalSvo
        viagem={coletaSvo}
        compacto
        onClose={vi.fn()}
        onConfirmar={onConfirmar}
      />,
    );

    expect(await screen.findByText(/Localização GPS capturada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Confirmar chegada/i }));

    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1));
    expect(onConfirmar.mock.calls[0]![1]).toMatchObject({
      deslocamentoId: 77,
      versao: 2,
      evidencia: { origem: 'GPS' },
    });
  });

  it('ModalIniciarViagem reconhece saída já concluída e não repete a transição', async () => {
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 1,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'));
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'CONCLUIDO' as const,
    }));
    render(
      <ModalIniciarViagem
        viagem={viagemAdm}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48215' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));
    await screen.findByText(/A chave de reenvio não pode mais ser usada/i);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));

    expect(await screen.findByText(/operação já foi concluída/i)).toBeInTheDocument();
    expect(onSalvar).toHaveBeenCalledOnce();
    expect(onReconciliarOperacao).toHaveBeenCalledOnce();
  });

  it('ModalChegadaLocalSvo só cria nova intenção após confirmar chegada pendente', async () => {
    simularUsuario(motoristaSvo);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: 77,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
    const onConfirmar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'))
      .mockResolvedValueOnce(undefined);
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'PENDENTE' as const,
    }));
    render(
      <ModalChegadaLocalSvo
        viagem={coletaSvo}
        onClose={vi.fn()}
        onConfirmar={onConfirmar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.click(screen.getByRole('button', { name: /Confirmar chegada/i }));
    await screen.findByText(/A chave de reenvio não pode mais ser usada/i);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));
    await waitFor(() => expect(capturarPosicaoOperacional).toHaveBeenCalledTimes(2));
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));

    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(2));
    expect(onConfirmar.mock.calls[0]![1]?.deslocamentoId).toBe(77);
    expect(onConfirmar.mock.calls[1]![1]?.deslocamentoId).toBe(77);
    expect(onConfirmar.mock.calls[1]![1]?.chave).not.toBe(onConfirmar.mock.calls[0]![1]?.chave);
  });

  it('ModalFinalizarViagem atualiza contexto e evidencia após confirmar finalização pendente', async () => {
    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'))
      .mockResolvedValueOnce(undefined);
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'PENDENTE' as const,
    }));
    render(
      <ModalFinalizarViagem
        viagem={viagemAdm}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro Final/i), { target: { value: '48220' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Chegada e Concluir/i }));
    await screen.findByText(/A chave de reenvio não pode mais ser usada/i);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));
    await waitFor(() => expect(capturarPosicaoOperacional).toHaveBeenCalledTimes(2));
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(2));
    expect(onSalvar.mock.calls[1]![2]?.chave).not.toBe(onSalvar.mock.calls[0]![2]?.chave);
    expect(onSalvar.mock.calls[1]![2]?.versao).toBe(1);
  });

  it('painel gerencial aprova/revoga dispensa GPS e revisa emergências GPS em aba dedicada', async () => {
    simularUsuario(gestorFrota);
    vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([
      {
        id: 29,
        status: 'PENDENTE',
        motivo: 'Garagem sem sinal',
        justificativa: null,
        autorizacaoId: null,
        excecaoFotoId: 14,
        revogada: false,
        expiraEm: null,
        criadoEm: null,
      },
    ]);
    vi.mocked(marcoGpsApi.decidirDispensa).mockResolvedValue({
      id: 29,
      status: 'APROVADA',
      motivo: 'Garagem sem sinal',
      justificativa: 'Aprovado pela gestão',
      autorizacaoId: 105,
      excecaoFotoId: 14,
      revogada: false,
      expiraEm: '2099-12-03T12:00:00.000Z',
      criadoEm: null,
    });

    render(<SecaoDispensasGpsGestor viagem={viagemAdm} />);
    expect(await screen.findByText(/Pedido #29 • Saída/i)).toBeInTheDocument();
    expect(screen.getByText('GPS + Foto')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Analisar dispensa #29/i }));
    fireEvent.change(screen.getByLabelText(/Justificativa da decisão/i), {
      target: { value: 'Aprovado pela gestão' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Aprovar dispensa/i }));

    await waitFor(() =>
      expect(marcoGpsApi.decidirDispensa).toHaveBeenCalledWith(
        29,
        'APROVADA',
        'Aprovado pela gestão',
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        expect.any(AbortSignal),
      ),
    );

    // Revisão de emergências GPS no ModalExcecoesOdometro
    vi.mocked(evidenciasOdometroApi.listarExcecoes).mockResolvedValue({
      dados: [],
      tem_mais: false,
    });
    vi.mocked(marcoGpsApi.listarEmergencias).mockResolvedValue([
      {
        id: 814,
        operacao: 'SVO',
        etapa: 'CHEGADA',
        viagemFrotaId: null,
        paradaId: null,
        versaoRoteiro: 1,
        deslocamentoSvoId: 77,
        ordemSvoId: 312,
        motivo: 'Sem sinal GPS na zona rural',
        autorId: 11,
        recebidoEm: '2026-12-02T20:14:00.000Z',
      },
    ]);
    vi.mocked(marcoGpsApi.decidirEmergencia).mockResolvedValue({
      id: 814,
      decisao_revisao: 'APROVADA',
    });

    render(<ModalExcecoesOdometro tipo="SVO" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Revisão de emergências GPS/i }));
    expect(await screen.findByText(/Checkpoint #814/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Revisar emergência #814/i }));
    fireEvent.change(screen.getByLabelText(/Parecer da revisão/i), {
      target: { value: 'Validado com a equipe SVO' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Aprovar revisão/i }));

    await waitFor(() =>
      expect(marcoGpsApi.decidirEmergencia).toHaveBeenCalledWith(
        814,
        'APROVADA',
        'Validado com a equipe SVO',
        expect.any(AbortSignal),
      ),
    );
  });

  it('isola solicitarDispensa por contexto/sessão (aborta e descarta sucesso/erro tardios após troca de viagem)', async () => {
    simularUsuario(motoristaFrota, 1);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 1,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([]);
    vi.mocked(capturarPosicaoOperacional).mockRejectedValue(criarErroGps('SEM_PERMISSAO'));

    let resolverA!: (valor: PedidoDispensaGps) => void;
    let sinalA: AbortSignal | undefined;
    vi.mocked(marcoGpsApi.solicitarDispensa).mockImplementationOnce((_marco, _motivo, opcoes) => {
      sinalA = opcoes?.signal;
      return new Promise<PedidoDispensaGps>((resolve) => {
        resolverA = resolve;
      });
    });

    const viagemA = { ...viagemAdm, id: 148 };
    const viagemB = { ...viagemAdm, id: 149 };

    const { rerender } = render(
      <ModalIniciarViagem viagem={viagemA} onClose={vi.fn()} onSalvar={vi.fn()} />,
    );

    const campoA = await screen.findByLabelText(/Motivo da dispensa de GPS/i);
    fireEvent.change(campoA, { target: { value: 'Motivo exclusivo da viagem A' } });
    fireEvent.click(screen.getByRole('button', { name: /Enviar pedido de dispensa de GPS/i }));

    await waitFor(() => expect(marcoGpsApi.solicitarDispensa).toHaveBeenCalledTimes(1));
    expect(sinalA).toBeDefined();
    expect(sinalA?.aborted).toBe(false);

    // Troca para a viagem B com o modal ainda montado e digita um novo rascunho em B
    rerender(<ModalIniciarViagem viagem={viagemB} onClose={vi.fn()} onSalvar={vi.fn()} />);
    expect(sinalA?.aborted).toBe(true);

    const campoB = await screen.findByLabelText(/Motivo da dispensa de GPS/i);
    fireEvent.change(campoB, { target: { value: 'Rascunho preservado da viagem B' } });

    // Resposta tardia do POST da viagem A não pode inserir o pedido em B nem apagar o rascunho de B
    await act(async () => {
      resolverA({
        id: 901,
        status: 'PENDENTE',
        motivo: 'Motivo exclusivo da viagem A',
        justificativa: null,
        autorizacaoId: null,
        excecaoFotoId: null,
        revogada: false,
        expiraEm: null,
        criadoEm: null,
      });
    });

    expect(screen.queryByText(/#901/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Motivo da dispensa de GPS/i)).toHaveValue(
      'Rascunho preservado da viagem B',
    );

    // Erro tardio de B após troca de sessão também não contamina a nova sessão
    let rejeitarB!: (erro: Error) => void;
    vi.mocked(marcoGpsApi.solicitarDispensa).mockImplementationOnce(
      () =>
        new Promise<PedidoDispensaGps>((_resolve, reject) => {
          rejeitarB = reject;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Enviar pedido de dispensa de GPS/i }));
    await waitFor(() => expect(marcoGpsApi.solicitarDispensa).toHaveBeenCalledTimes(2));

    simularUsuario(motoristaFrota, 2);
    rerender(<ModalIniciarViagem viagem={viagemB} onClose={vi.fn()} onSalvar={vi.fn()} />);

    await act(async () => {
      rejeitarB(new ApiError('Erro tardio da sessão anterior', 500));
    });

    expect(screen.queryByText(/Erro tardio da sessão anterior/i)).not.toBeInTheDocument();
  });

  it('recupera conflito de versão, bloqueia GPS_REENVIO_CONFLITO e mantém bloqueio em resultado indeterminado', async () => {
    simularUsuario(motoristaFrota, 1);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.mocked(marcoGpsApi.consultarPolitica)
      .mockResolvedValueOnce({
        versao: 1,
        gpsObrigatorio: true,
        deslocamentoId: null,
        saidaFisicaRegistrada: false,
        ordemReferenciaFinal: null,
      })
      .mockResolvedValueOnce({
        versao: 2,
        gpsObrigatorio: true,
        deslocamentoId: null,
        saidaFisicaRegistrada: false,
        ordemReferenciaFinal: null,
      });
    vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([]);
    vi.mocked(capturarPosicaoOperacional).mockResolvedValue({
      latitude: -10.9111,
      longitude: -37.0717,
      precisaoMetros: 20,
      capturadoEm: '2026-12-03T10:00:00.000Z',
    });

    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Versão incompatível', 409, [], 'GPS_MARCO_CONFLITO'))
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'));
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'INDETERMINADO' as const,
    }));

    render(
      <ModalIniciarViagem
        viagem={viagemAdm}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);

    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48215' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));

    // Reconsulta a política após 409 GPS_MARCO_CONFLITO e atualiza para versão 2
    await waitFor(() => expect(marcoGpsApi.consultarPolitica).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/versão 2/i)).toBeInTheDocument();

    const chaveVersao1 = onSalvar.mock.calls[0]?.[2]?.chave;
    expect(onSalvar.mock.calls[0]?.[2]?.versao).toBe(1);

    // Novo envio após reconciliação usa versão 2 com nova chave
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(2));
    const chaveVersao2 = onSalvar.mock.calls[1]?.[2]?.chave;
    expect(onSalvar.mock.calls[1]?.[2]?.versao).toBe(2);
    expect(chaveVersao2).not.toBe(chaveVersao1);

    // Um conflito de chave não permite o retry repetitivo.
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
    expect(onSalvar).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/A chave de reenvio não pode mais ser usada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));
    expect(await screen.findByText(/tentativa está bloqueada/i)).toBeInTheDocument();
    expect(onSalvar).toHaveBeenCalledTimes(2);
  });

  it('401 invalida acesso, limpa estado protegido e bloqueia nova confirmação', async () => {
    simularUsuario(motoristaFrota, 1);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 1,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: false,
      ordemReferenciaFinal: null,
    });
    vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([]);
    vi.mocked(capturarPosicaoOperacional).mockResolvedValue({
      latitude: -10.9111,
      longitude: -37.0717,
      precisaoMetros: 20,
      capturadoEm: '2026-12-03T10:00:00.000Z',
    });
    const onSalvar = vi.fn().mockRejectedValue(new ApiError('Sessão expirada', 401));
    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48215' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));
    expect(await screen.findByText(/Acesso ou sessão encerrada/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tentar novamente/i })).toBeDisabled();
  });

  it('invalida modal de encerramento quando o deslocamento SVO muda durante a ação', async () => {
    simularUsuario(motoristaSvo);
    vi.mocked(marcoGpsApi.consultarPolitica)
      .mockResolvedValueOnce({
        versao: 2,
        gpsObrigatorio: true,
        deslocamentoId: 80,
        saidaFisicaRegistrada: true,
        ordemReferenciaFinal: 312,
      })
      .mockResolvedValueOnce({
        versao: 3,
        gpsObrigatorio: true,
        deslocamentoId: 81,
        saidaFisicaRegistrada: true,
        ordemReferenciaFinal: 312,
      });
    const onSalvar = vi.fn().mockRejectedValue(
      new ApiError('Versão ou deslocamento incompatível', 409, [], 'GPS_MARCO_CONFLITO'),
    );
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      versao: 3,
      status: 'OBSOLETO' as const,
      deslocamentoId: 81,
    }));
    render(
      <ModalFinalizarViagem
        viagem={coletaSvo}
        encerramento={{ deslocamentoId: 80, ordemReferenciaId: 312, kmInicial: 12000, kmMinimo: 12000 }}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro Final/i), { target: { value: '12010' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar encerramento físico/i }));

    expect(await screen.findByText(/agora #81/i)).toBeInTheDocument();
    expect(onSalvar).toHaveBeenCalledOnce();
    expect(onSalvar.mock.calls[0]![2]).toMatchObject({ deslocamentoId: 80 });
    expect(onReconciliarOperacao).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: /Tentar novamente/i })).toBeDisabled();
  });

  it('não repete GPS_REENVIO_CONFLITO quando a operação já foi concluída', async () => {
    simularUsuario(motoristaSvo);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: 80,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: 312,
    });
    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'));
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'CONCLUIDO' as const,
      deslocamentoId: 80,
    }));
    render(
      <ModalFinalizarViagem
        viagem={coletaSvo}
        encerramento={{ deslocamentoId: 80, ordemReferenciaId: 312, kmInicial: 12000, kmMinimo: 12000 }}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro Final/i), { target: { value: '12010' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar encerramento físico/i }));
    await screen.findByText(/A chave de reenvio não pode mais ser usada/i);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));

    expect(await screen.findByText(/operação já foi concluída/i)).toBeInTheDocument();
    expect(onSalvar).toHaveBeenCalledOnce();
    expect(onReconciliarOperacao).toHaveBeenCalledOnce();
  });

  it('permite nova chave somente após confirmar que o deslocamento segue pendente', async () => {
    simularUsuario(motoristaSvo);
    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: 80,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: 312,
    });
    const onSalvar = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('Conflito de reenvio', 409, [], 'GPS_REENVIO_CONFLITO'))
      .mockResolvedValueOnce(undefined);
    const onReconciliarOperacao = vi.fn(async (contexto: ContextoReconciliacaoOperacao) => ({
      ...contexto,
      status: 'PENDENTE' as const,
      deslocamentoId: 80,
    }));
    render(
      <ModalFinalizarViagem
        viagem={coletaSvo}
        encerramento={{ deslocamentoId: 80, ordemReferenciaId: 312, kmInicial: 12000, kmMinimo: 12000 }}
        onClose={vi.fn()}
        onSalvar={onSalvar}
        onReconciliarOperacao={onReconciliarOperacao}
      />,
    );
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.change(screen.getByLabelText(/Odômetro Final/i), { target: { value: '12010' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirmar encerramento físico/i }));
    await screen.findByText(/A chave de reenvio não pode mais ser usada/i);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar estado da operação/i }));
    await screen.findByText(/Localização GPS capturada/i);
    fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));

    await waitFor(() => expect(onSalvar).toHaveBeenCalledTimes(2));
    expect(onSalvar.mock.calls[0]![2]).toMatchObject({ deslocamentoId: 80 });
    expect(onSalvar.mock.calls[1]![2]).toMatchObject({ deslocamentoId: 80 });
    expect(onSalvar.mock.calls[1]![2]?.chave).not.toBe(onSalvar.mock.calls[0]![2]?.chave);
  });

  it('SecaoDispensasGpsGestor exibe, aprova e revalida dispensas de PARADA administrativa ao revisar roteiro', async () => {
    simularUsuario(gestorFrota, 1);
    const viagemEmAndamento = {
      ...viagemAdm,
      id: 148,
      solicitacao_id: 501,
      status: 'EM_ANDAMENTO' as const,
    };

    vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
      versao: 2,
      gpsObrigatorio: true,
      deslocamentoId: null,
      saidaFisicaRegistrada: true,
      ordemReferenciaFinal: null,
    });
    vi.mocked(roteiroAdministrativoApi.consultar)
      .mockResolvedValueOnce({
        solicitacaoId: 501,
        versaoRoteiro: 2,
        versaoRoteiroAprovada: 1,
        versaoRoteiroInicio: 1,
        viagemId: 148,
        viagemStatus: 'EM_ANDAMENTO',
        inicioPrevisto: null,
        fimPrevisto: null,
        retornarOrigem: false,
        origem: { endereco: 'FSPH Capucho', coordenadas: null },
        destino: { endereco: 'Hospital Regional', coordenadas: null },
        paradas: [
          {
            id: 70,
            ordem: 1,
            endereco: 'Hemose Itabaiana',
            coordenadas: null,
            estado: 'PENDENTE',
            decididoEm: null,
            justificativaDecisao: null,
          },
          {
            id: 71,
            ordem: 2,
            endereco: 'Lacen Propriá',
            coordenadas: null,
            estado: 'REALIZADA',
            decididoEm: '2026-12-03T09:00:00.000Z',
            justificativaDecisao: null,
          },
        ],
        distanciaEstimadaMetros: null,
        metodoCalculoDistancia: null,
        geometriaRoteiro: null,
      })
      .mockResolvedValue({
        solicitacaoId: 501,
        versaoRoteiro: 3,
        versaoRoteiroAprovada: 1,
        versaoRoteiroInicio: 1,
        viagemId: 148,
        viagemStatus: 'EM_ANDAMENTO',
        inicioPrevisto: null,
        fimPrevisto: null,
        retornarOrigem: false,
        origem: { endereco: 'FSPH Capucho', coordenadas: null },
        destino: { endereco: 'Hospital Regional', coordenadas: null },
        paradas: [
          {
            id: 70,
            ordem: 1,
            endereco: 'Hemose Itabaiana',
            coordenadas: null,
            estado: 'PENDENTE',
            decididoEm: null,
            justificativaDecisao: null,
          },
        ],
        distanciaEstimadaMetros: null,
        metodoCalculoDistancia: null,
        geometriaRoteiro: null,
      });

    vi.mocked(marcoGpsApi.consultarDispensas).mockImplementation(async (marco) => {
      if (marco.etapa === 'PARADA' && 'paradaId' in marco && marco.paradaId === 70) {
        return [
          {
            id: 410,
            status: 'PENDENTE',
            motivo: 'Sem sinal GPS no pátio da parada 1',
            justificativa: null,
            autorizacaoId: null,
            excecaoFotoId: null,
            revogada: false,
            expiraEm: null,
            criadoEm: null,
          },
        ];
      }
      if (marco.etapa === 'PARADA' && 'paradaId' in marco && marco.paradaId === 71) {
        return [
          {
            id: 411,
            status: 'PENDENTE',
            motivo: 'Pedido antigo da parada já realizada',
            justificativa: null,
            autorizacaoId: null,
            excecaoFotoId: null,
            revogada: false,
            expiraEm: null,
            criadoEm: null,
          },
        ];
      }
      return [];
    });

    vi.mocked(marcoGpsApi.decidirDispensa).mockResolvedValue({
      id: 410,
      status: 'APROVADA',
      motivo: 'Sem sinal GPS no pátio da parada 1',
      justificativa: 'Aprovada para parada 1',
      autorizacaoId: 500,
      excecaoFotoId: null,
      revogada: false,
      expiraEm: '2099-12-03T12:00:00.000Z',
      criadoEm: null,
    });

    const { rerender } = render(
      <SecaoDispensasGpsGestor viagem={viagemEmAndamento} revisaoRoteiro={0} />,
    );

    expect(await screen.findByText(/Pedido #410 • Parada #1 \(v2\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Hemose Itabaiana/i)).toBeInTheDocument();
    expect(screen.getByText(/Parada pendente/i)).toBeInTheDocument();
    // Parada #2 já realizada não oferece ação de analisar
    expect(
      screen.queryByRole('button', { name: /Analisar dispensa #411/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Analisar dispensa #410/i }));
    fireEvent.change(screen.getByLabelText(/Justificativa da decisão/i), {
      target: { value: 'Aprovada para parada 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Aprovar dispensa/i }));

    await waitFor(() =>
      expect(marcoGpsApi.decidirDispensa).toHaveBeenCalledWith(
        410,
        'APROVADA',
        'Aprovada para parada 1',
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        expect.any(AbortSignal),
      ),
    );

    // Revisão de roteiro dispara nova consulta com a versão v3
    rerender(<SecaoDispensasGpsGestor viagem={viagemEmAndamento} revisaoRoteiro={1} />);
    await waitFor(() =>
      expect(marcoGpsApi.consultarDispensas).toHaveBeenCalledWith(
        {
          operacao: 'ADMINISTRATIVA',
          viagemId: 148,
          etapa: 'PARADA',
          paradaId: 70,
          versao: 3,
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it('invalida dispensa expirada enquanto o modal permanece aberto com relógio controlado sem recarregar', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
      simularUsuario(motoristaFrota, 1);

      vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
        versao: 1,
        gpsObrigatorio: true,
        deslocamentoId: null,
        saidaFisicaRegistrada: false,
        ordemReferenciaFinal: null,
      });
      vi.mocked(capturarPosicaoOperacional).mockRejectedValue(criarErroGps('INDISPONIVEL'));
      vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([
        {
          id: 77,
          status: 'APROVADA',
          motivo: 'Sem sinal na garagem',
          justificativa: 'Liberado por 1 minuto',
          autorizacaoId: 880,
          excecaoFotoId: null,
          revogada: false,
          expiraEm: '2026-12-03T12:01:00.000Z',
          criadoEm: null,
        },
      ]);

      const onSalvar = vi.fn().mockResolvedValue(undefined);
      render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByText(/Dispensa de GPS autorizada/i)).toBeInTheDocument();

      // Avança o relógio além do vencimento sem recarregar o modal
      await act(async () => {
        vi.advanceTimersByTime(65_000);
      });

      expect(screen.queryByText(/Dispensa de GPS autorizada/i)).not.toBeInTheDocument();
      expect(screen.getByText(/Dispensa de GPS expirada/i)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48220' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));

      expect(onSalvar).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserva payload congelado em retry após falha 503 mesmo se o relógio passar do vencimento da dispensa', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));
      simularUsuario(motoristaFrota, 1);

      vi.mocked(marcoGpsApi.consultarPolitica).mockResolvedValue({
        versao: 1,
        gpsObrigatorio: true,
        deslocamentoId: null,
        saidaFisicaRegistrada: false,
        ordemReferenciaFinal: null,
      });
      vi.mocked(capturarPosicaoOperacional).mockRejectedValue(criarErroGps('INDISPONIVEL'));
      vi.mocked(marcoGpsApi.consultarDispensas).mockResolvedValue([
        {
          id: 78,
          status: 'APROVADA',
          motivo: 'Sem sinal na garagem',
          justificativa: 'Liberado',
          autorizacaoId: 881,
          excecaoFotoId: null,
          revogada: false,
          expiraEm: '2026-12-03T12:01:00.000Z',
          criadoEm: null,
        },
      ]);

      const onSalvar = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('Serviço temporariamente indisponível', 503))
        .mockResolvedValueOnce(undefined);

      render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      fireEvent.change(screen.getByLabelText(/Odômetro de Saída/i), { target: { value: '48221' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirmar Saída/i }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onSalvar).toHaveBeenCalledTimes(1);

      // Mesmo avançando o relógio após a resposta incerta 503, o retry preserva a mesma chave e dispensa
      await act(async () => {
        vi.advanceTimersByTime(65_000);
      });

      fireEvent.click(screen.getByRole('button', { name: /Tentar novamente/i }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(onSalvar).toHaveBeenCalledTimes(2);
      expect(onSalvar.mock.calls[1]?.[2]).toEqual(onSalvar.mock.calls[0]?.[2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pagina emergências por cursor apos (> 50 registros) sem ocultar outra operação nem duplicar após revisão', async () => {
    simularUsuario(gestorFrota, 1);
    vi.mocked(evidenciasOdometroApi.listarExcecoes).mockResolvedValue({
      dados: [],
      tem_mais: false,
    });

    const pagina1SoAdm: EmergenciaGpsPendente[] = Array.from({ length: 50 }, (_, idx) => ({
      id: idx + 1,
      operacao: 'ADMINISTRATIVA',
      etapa: 'SAIDA',
      viagemFrotaId: 100 + idx,
      paradaId: null,
      versaoRoteiro: 1,
      deslocamentoSvoId: null,
      ordemSvoId: null,
      motivo: `Emergência ADM #${idx + 1}`,
      autorId: 10,
      recebidoEm: '2026-12-03T08:00:00.000Z',
    }));

    const pagina2ComSvo: EmergenciaGpsPendente[] = [
      ...Array.from({ length: 49 }, (_, idx) => ({
        id: 51 + idx,
        operacao: 'ADMINISTRATIVA' as const,
        etapa: 'FINAL' as const,
        viagemFrotaId: 200 + idx,
        paradaId: null,
        versaoRoteiro: 1,
        deslocamentoSvoId: null,
        ordemSvoId: null,
        motivo: `Emergência ADM #${51 + idx}`,
        autorId: 10,
        recebidoEm: '2026-12-03T08:10:00.000Z',
      })),
      {
        id: 100,
        operacao: 'SVO',
        etapa: 'CHEGADA',
        viagemFrotaId: null,
        paradaId: null,
        versaoRoteiro: 1,
        deslocamentoSvoId: 77,
        ordemSvoId: 312,
        motivo: 'Emergência SVO na página 2',
        autorId: 11,
        recebidoEm: '2026-12-03T08:15:00.000Z',
      },
    ];

    const pagina3ComSvo: EmergenciaGpsPendente[] = [
      {
        id: 101,
        operacao: 'SVO',
        etapa: 'ENTREGA',
        viagemFrotaId: null,
        paradaId: null,
        versaoRoteiro: 1,
        deslocamentoSvoId: 77,
        ordemSvoId: 313,
        motivo: 'Emergência SVO na página 3',
        autorId: 11,
        recebidoEm: '2026-12-03T08:20:00.000Z',
      },
    ];

    const bancoEmergencias: EmergenciaGpsPendente[] = [
      ...pagina1SoAdm,
      ...pagina2ComSvo,
      ...pagina3ComSvo,
    ];
    const revisados = new Set<number>();

    vi.mocked(marcoGpsApi.listarEmergencias).mockImplementation(async (apos = 0) =>
      bancoEmergencias.filter((e) => !revisados.has(e.id) && e.id > apos).slice(0, 50),
    );
    vi.mocked(marcoGpsApi.decidirEmergencia).mockImplementation(async (id, decisao) => {
      revisados.add(id);
      return { id, decisao_revisao: decisao };
    });

    render(<ModalExcecoesOdometro tipo="SVO" onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('tab', { name: /Revisão de emergências GPS/i }));

    // Página 1 só tinha ADM -> avança automaticamente para apos=50 e encontra SVO #100
    expect(await screen.findByText(/Checkpoint #100/i)).toBeInTheDocument();
    expect(marcoGpsApi.listarEmergencias).toHaveBeenCalledWith(0, expect.any(AbortSignal));
    expect(marcoGpsApi.listarEmergencias).toHaveBeenCalledWith(50, expect.any(AbortSignal));

    // Carrega mais emergências -> encontra SVO #101 sem duplicar #100
    fireEvent.click(screen.getByRole('button', { name: /Carregar mais emergências/i }));
    expect(await screen.findByText(/Checkpoint #101/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Checkpoint #100/i)).toHaveLength(1);

    // Aprova #100 -> reconcilia mantendo #101 visível e sem #100
    fireEvent.click(screen.getByRole('button', { name: /Revisar emergência #100/i }));
    fireEvent.change(screen.getByLabelText(/Parecer da revisão/i), {
      target: { value: 'Emergência SVO validada' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Aprovar revisão/i }));

    await waitFor(() => expect(screen.queryByText(/Checkpoint #100/i)).not.toBeInTheDocument());
    expect(await screen.findByText(/Checkpoint #101/i)).toBeInTheDocument();
  });
});
