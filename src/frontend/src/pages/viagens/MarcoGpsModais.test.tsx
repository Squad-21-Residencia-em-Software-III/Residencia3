import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECURSOS_BACKEND } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { evidenciasOdometroApi } from '../../services/api/evidenciasOdometroApi';
import { ApiError } from '../../services/api/http';
import { marcoGpsApi } from '../../services/api/marcoGpsApi';
import { PERFIS, type Usuario } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import { capturarPosicaoOperacional, criarErroGps } from '../../utils/geolocalizacaoOperacional';
import { ModalChegadaLocalSvo } from './ModalChegadaLocalSvo';
import { ModalExcecoesOdometro } from './ModalExcecoesOdometro';
import { ModalFinalizarViagem } from './ModalFinalizarViagem';
import { ModalIniciarViagem } from './ModalIniciarViagem';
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
      fotosOdometro: false,
      gpsObrigatorio: true,
      emergenciaGps: false,
    });
    simularUsuario(motoristaFrota);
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
    const onSalvar = vi.fn().mockResolvedValue(undefined);
    render(<ModalIniciarViagem viagem={viagemAdm} onClose={vi.fn()} onSalvar={onSalvar} />);

    fireEvent.change(screen.getByLabelText(/Odômetro de Saída/), { target: { value: '48210' } });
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
      ),
    );
  });
});
