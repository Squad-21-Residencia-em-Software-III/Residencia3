import { afterEach, describe, expect, it } from 'vitest';
import { versaoAvisoPrivacidadeReconhecida, versoesAvisoPrivacidadeSvo } from '../config/avisoPrivacidadeSvo';
import {
  formatarCnpj,
  formatarCpf,
  mascararCnpj,
  mascararCpf,
  mascararDocumentoGenerico,
} from '../utils/documentosSvo';
import {
  cnpjValido,
  correcaoExternaSvoSchema,
  cpfValido,
  criarSolicitacaoSvoExternaSchema,
  type CriarSolicitacaoSvoExternaInput,
} from '../validators/solicitacaoSvoExternaSchemas';

// Todos os dados abaixo são sintéticos
const AGORA = new Date('2026-11-27T15:00:00.000Z');
const schema = criarSolicitacaoSvoExternaSchema(() => AGORA);

const base = {
  tipo_solicitante: 'PESSOA_FISICA',
  nome_solicitante: 'Maria Teste da Silva',
  telefone_solicitante: '(79) 99999-0000',
  email_solicitante: 'maria.teste@example.com',
  cpf_solicitante: '529.982.247-25',
  nome_falecido: 'Joao Teste Falecido',
  local_ocorrencia: 'Rua Fictícia dos Testes',
  numero_imovel: '123',
  descricao_ocorrencia: 'Descrição sintética da ocorrência para teste.',
  data_hora_ocorrencia: '2026-11-27T10:30:00-03:00',
  ciencia_aviso_privacidade: true,
  versao_aviso_privacidade: '2026-11-v1',
};

const validar = (extra: Record<string, unknown> = {}) => schema.safeParse({ ...base, ...extra });

function mensagens(resultado: ReturnType<typeof validar>): string {
  return resultado.success ? '' : JSON.stringify(resultado.error.issues);
}

describe('solicitacaoSvoExternaSchema (SCRUM-264)', () => {
  it('aceita payload mínimo válido e aplica padrões', () => {
    const resultado = validar();
    expect(resultado.success).toBe(true);
    const dados = resultado.data as CriarSolicitacaoSvoExternaInput;
    expect(dados.sem_numero_imovel).toBe(false);
    expect(dados.fora_area_cobertura).toBe(false);
    expect(dados.cpf_solicitante).toBe('52998224725');
    expect(dados.data_hora_ocorrencia).toBe('2026-11-27T13:30:00.000Z');
  });

  it('normaliza espaços, e-mail e campos opcionais vazios', () => {
    const resultado = validar({
      nome_solicitante: '  Maria   Teste  ',
      email_solicitante: '  MARIA@Example.COM ',
      complemento_ocorrencia: '   ',
      ponto_referencia: '',
      documento_falecido: null,
    });
    expect(resultado.success).toBe(true);
    const dados = resultado.data as CriarSolicitacaoSvoExternaInput;
    expect(dados.nome_solicitante).toBe('Maria Teste');
    expect(dados.email_solicitante).toBe('maria@example.com');
    expect(dados.complemento_ocorrencia).toBeUndefined();
    expect(dados.ponto_referencia).toBeUndefined();
    expect(dados.documento_falecido).toBeUndefined();
  });

  describe('campos controlados pelo servidor', () => {
    it.each([
      'status', 'canal_origem', 'registrante_id', 'protocolo', 'destino',
      'gestor_id', 'prioridade', 'material_sensivel', 'confirmado_por',
    ])('rejeita o campo %s', (campo) => {
      const resultado = validar({ [campo]: 'x' });
      expect(resultado.success).toBe(false);
    });
  });

  describe('CPF', () => {
    it('valida dígitos verificadores e preserva zeros iniciais', () => {
      expect(cpfValido('52998224725')).toBe(true);
      expect(cpfValido('11144477735')).toBe(true);
      expect(cpfValido('01234567890')).toBe(true);
      expect(cpfValido('012.345.678-90')).toBe(true);
      expect(cpfValido('52998224726')).toBe(false);
      expect(cpfValido('11111111111')).toBe(false);
      expect(cpfValido('1234567890')).toBe(false);
      expect(cpfValido('529.982.247-2A')).toBe(false);
    });

    it('aceita com ou sem máscara, preserva zero inicial e rejeita inválido/ausente', () => {
      expect(validar({ cpf_solicitante: '52998224725' }).success).toBe(true);
      const comZero = validar({ cpf_solicitante: '012.345.678-90' });
      expect(comZero.success).toBe(true);
      if (comZero.success) expect(comZero.data.cpf_solicitante).toBe('01234567890');
      expect(validar({ cpf_solicitante: undefined }).success).toBe(false);
      expect(validar({ cpf_solicitante: '' }).success).toBe(false);
      expect(validar({ cpf_solicitante: '529.982.247-26' }).success).toBe(false);
      expect(validar({ cpf_solicitante: '111.111.111-11' }).success).toBe(false);
      expect(validar({ cpf_solicitante: 'abc' }).success).toBe(false);
      expect(validar({ cpf_solicitante: '529.982.247-2a' }).success).toBe(false);
    });

    it('rejeita CNPJ para pessoa física (sozinho ou combinado com CPF)', () => {
      expect(validar({ cnpj_solicitante: '11.222.333/0001-81' }).success).toBe(false);
      expect(validar({ cpf_solicitante: undefined, cnpj_solicitante: '12.ABC.345/01DE-35' }).success).toBe(false);
    });
  });

  describe('CNPJ numérico legado e alfanumérico (IN RFB 2.229/2024 — SCRUM-411)', () => {
    it('valida formato e dígitos verificadores (numérico, zero inicial e alfanumérico)', () => {
      expect(cnpjValido('11.222.333/0001-81')).toBe(true);
      expect(cnpjValido('11222333000181')).toBe(true);
      expect(cnpjValido('00.394.460/0058-87')).toBe(true);
      expect(cnpjValido('12.ABC.345/01DE-35')).toBe(true);
      expect(cnpjValido('12.abc.345/01de-35')).toBe(true);
      expect(cnpjValido('00.ABC.123/0001-86')).toBe(true);

      expect(cnpjValido('11.222.333/0001-82')).toBe(false);
      expect(cnpjValido('12.ABC.345/01DE-36')).toBe(false);
      expect(cnpjValido('12.ABC.345/01DE-3A')).toBe(false);
      expect(cnpjValido('12.ÁBC.345/01DE-35')).toBe(false);
      expect(cnpjValido('12.ßC.345/01DE-35')).toBe(false);
      expect(cnpjValido('00.000.000/0000-00')).toBe(false);
      expect(cnpjValido('11.111.111/1111-11')).toBe(false);
      expect(cnpjValido('00000000000000')).toBe(false);
      expect(cnpjValido('12ABC34501DE3')).toBe(false);
    });

    it('instituição aceita CPF do representante OU CNPJ (numérico/alfanumérico), nunca ambos nem nenhum', () => {
      const instCpf = validar({ tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Teste' });
      expect(instCpf.success).toBe(true);
      if (instCpf.success) {
        expect(instCpf.data.cpf_solicitante).toBe('52998224725');
        expect(instCpf.data.cnpj_solicitante).toBeUndefined();
      }

      const instCnpjNum = validar({
        tipo_solicitante: 'INSTITUICAO',
        nome_instituicao: 'Hospital Teste',
        cpf_solicitante: undefined,
        cnpj_solicitante: '00.394.460/0058-87',
      });
      expect(instCnpjNum.success).toBe(true);
      if (instCnpjNum.success) {
        expect(instCnpjNum.data.cpf_solicitante).toBeUndefined();
        expect(instCnpjNum.data.cnpj_solicitante).toBe('00394460005887');
      }

      const instCnpjAlfa = validar({
        tipo_solicitante: 'INSTITUICAO',
        nome_instituicao: 'Hospital Alfanumérico',
        cpf_solicitante: undefined,
        cnpj_solicitante: '12.abc.345/01de-35',
      });
      expect(instCnpjAlfa.success).toBe(true);
      if (instCnpjAlfa.success) {
        expect(instCnpjAlfa.data.cpf_solicitante).toBeUndefined();
        expect(instCnpjAlfa.data.cnpj_solicitante).toBe('12ABC34501DE35');
      }

      // Nem CPF nem CNPJ -> rejeitado
      expect(
        validar({
          tipo_solicitante: 'INSTITUICAO',
          nome_instituicao: 'Hospital Teste',
          cpf_solicitante: undefined,
          cnpj_solicitante: undefined,
        }).success,
      ).toBe(false);

      // Ambos informados -> rejeitado por minimização
      expect(
        validar({
          tipo_solicitante: 'INSTITUICAO',
          nome_instituicao: 'Hospital Teste',
          cpf_solicitante: '529.982.247-25',
          cnpj_solicitante: '12.ABC.345/01DE-35',
        }).success,
      ).toBe(false);
    });

    it('formata e mascara CPF, CNPJ e documento genérico sem expor valor integral', () => {
      expect(formatarCpf('01234567890')).toBe('012.345.678-90');
      expect(mascararCpf('01234567890')).toBe('***.345.678-**');
      expect(formatarCnpj('00ABC123000186')).toBe('00.ABC.123/0001-86');
      expect(mascararCnpj('00ABC123000186')).toBe('**.***.123/0001-**');
      expect(mascararDocumentoGenerico('529.982.247-25')).toBe('***.982.247-**');
      expect(mascararDocumentoGenerico('RG 12345678')).toBe('RG*******78');
      expect(mascararDocumentoGenerico('1234')).toBe('****');
    });

    it('correção externa continua rejeitando tentativa de alterar CPF ou CNPJ', () => {
      const baseCorrecao = {
        protocolo: 'SVO-20261205-ABCDEFGHJKLM',
        credencial: 'a'.repeat(43),
        versao: 1,
        telefone_solicitante: '(79) 98888-0000',
      };
      expect(correcaoExternaSvoSchema.safeParse({ ...baseCorrecao, cpf_solicitante: '52998224725' }).success).toBe(false);
      expect(correcaoExternaSvoSchema.safeParse({ ...baseCorrecao, cnpj_solicitante: '12ABC34501DE35' }).success).toBe(false);
    });
  });

  describe('tipo institucional', () => {
    it('exige o nome da instituição para INSTITUICAO', () => {
      expect(validar({ tipo_solicitante: 'INSTITUICAO' }).success).toBe(false);
      expect(validar({ tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'Hospital Teste' }).success).toBe(true);
      // mínimo declarado de 2 caracteres também para o nome da instituição
      expect(validar({ tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'H' }).success).toBe(false);
      expect(validar({ tipo_solicitante: 'INSTITUICAO', nome_instituicao: 'HU' }).success).toBe(true);
    });

    it('rejeita nome de instituição para pessoa física e tipo desconhecido', () => {
      expect(validar({ nome_instituicao: 'Hospital Teste' }).success).toBe(false);
      expect(validar({ tipo_solicitante: 'OUTRO' }).success).toBe(false);
    });
  });

  describe('número do imóvel', () => {
    it('exige número ou a marcação sem número, nunca os dois', () => {
      expect(validar({ numero_imovel: undefined }).success).toBe(false);
      expect(validar({ numero_imovel: undefined, sem_numero_imovel: true }).success).toBe(true);
      expect(validar({ numero_imovel: '10', sem_numero_imovel: true }).success).toBe(false);
    });
  });

  describe('coordenadas', () => {
    it('aceita o par completo ou nenhuma', () => {
      expect(validar({ latitude_ocorrencia: -10.9, longitude_ocorrencia: -37.07 }).success).toBe(true);
      expect(validar({ latitude_ocorrencia: -10.9 }).success).toBe(false);
      expect(validar({ longitude_ocorrencia: -37.07 }).success).toBe(false);
    });

    it('força fora_area_cobertura quando as coordenadas estão fora do retângulo de Sergipe', () => {
      const fora = validar({ latitude_ocorrencia: -23.55, longitude_ocorrencia: -46.63, fora_area_cobertura: false });
      expect(fora.success && fora.data.fora_area_cobertura).toBe(true);
    });

    it('mantém o informado dentro do retângulo ou sem coordenadas (endereço manual é aceito)', () => {
      const dentro = validar({ latitude_ocorrencia: -10.9, longitude_ocorrencia: -37.07, fora_area_cobertura: false });
      expect(dentro.success && dentro.data.fora_area_cobertura).toBe(false);
      const manual = validar({ fora_area_cobertura: true });
      expect(manual.success && manual.data.fora_area_cobertura).toBe(true);
      const padrao = validar();
      expect(padrao.success && padrao.data.fora_area_cobertura).toBe(false);
    });

    it('rejeita fora do intervalo e valores não numéricos', () => {
      expect(validar({ latitude_ocorrencia: 91, longitude_ocorrencia: 0 }).success).toBe(false);
      expect(validar({ latitude_ocorrencia: 0, longitude_ocorrencia: -181 }).success).toBe(false);
      expect(validar({ latitude_ocorrencia: '1', longitude_ocorrencia: '2' }).success).toBe(false);
    });
  });

  describe('data e hora da ocorrência', () => {
    it('rejeita data futura, sem fuso e inválida', () => {
      expect(validar({ data_hora_ocorrencia: '2026-11-27T20:00:00-03:00' }).success).toBe(false);
      expect(validar({ data_hora_ocorrencia: '2026-11-27T10:30:00' }).success).toBe(false);
      expect(validar({ data_hora_ocorrencia: 'ontem' }).success).toBe(false);
    });

    it('não tem tolerância: só o instante atual ou anterior é aceito (regra a confirmar com a instituição)', () => {
      expect(validar({ data_hora_ocorrencia: '2026-11-27T15:00:00.000Z' }).success).toBe(true);
      expect(validar({ data_hora_ocorrencia: '2026-11-27T15:00:00.001Z' }).success).toBe(false);
      expect(validar({ data_hora_ocorrencia: '2026-11-27T15:04:00.000Z' }).success).toBe(false);
    });
  });

  describe('limites de tamanho (ADR-07 / schema da SCRUM-263)', () => {
    it('endereço até 255 e descrição até 2000', () => {
      expect(validar({ local_ocorrencia: 'a'.repeat(255) }).success).toBe(true);
      expect(validar({ local_ocorrencia: 'a'.repeat(256) }).success).toBe(false);
      expect(validar({ descricao_ocorrencia: 'a'.repeat(2000) }).success).toBe(true);
      expect(validar({ descricao_ocorrencia: 'a'.repeat(2001) }).success).toBe(false);
      expect(validar({ informacoes_medicas: 'a'.repeat(2001) }).success).toBe(false);
      expect(validar({ complemento_ocorrencia: 'a'.repeat(121) }).success).toBe(false);
      expect(validar({ numero_imovel: 'a'.repeat(31) }).success).toBe(false);
    });

    it('rejeita mínimos e caracteres de controle', () => {
      expect(validar({ nome_solicitante: 'A' }).success).toBe(false);
      expect(validar({ descricao_ocorrencia: 'abc' }).success).toBe(false);
      expect(validar({ nome_falecido: 'Joao\u0000Teste' }).success).toBe(false);
    });
  });

  describe('contato e aviso de privacidade', () => {
    it('rejeita e-mail e telefone inválidos', () => {
      expect(validar({ email_solicitante: 'sem-arroba' }).success).toBe(false);
      expect(validar({ telefone_solicitante: 'abcdefgh' }).success).toBe(false);
      expect(validar({ telefone_solicitante: '--------' }).success).toBe(false);
    });

    it('exige ciência do aviso e a versão', () => {
      expect(validar({ ciencia_aviso_privacidade: false }).success).toBe(false);
      expect(validar({ ciencia_aviso_privacidade: undefined }).success).toBe(false);
      expect(validar({ versao_aviso_privacidade: '' }).success).toBe(false);
    });

    describe('versão do aviso de privacidade', () => {
      afterEach(() => {
        delete process.env.AVISO_PRIVACIDADE_SVO_VERSOES;
      });

      it('sem lista configurada valida só o formato', () => {
        expect(validar({ versao_aviso_privacidade: '2026-11-v1' }).success).toBe(true);
        expect(validar({ versao_aviso_privacidade: 'versão com espaços' }).success).toBe(false);
      });

      it('com lista configurada aceita apenas versões reconhecidas', () => {
        process.env.AVISO_PRIVACIDADE_SVO_VERSOES = '2026-11-v1, 2026-12-v2';
        expect(validar({ versao_aviso_privacidade: '2026-12-v2' }).success).toBe(true);
        expect(validar({ versao_aviso_privacidade: '2026-11-v9' }).success).toBe(false);
      });

      it('lista malformada falha com erro claro', () => {
        expect(() => versoesAvisoPrivacidadeSvo({ AVISO_PRIVACIDADE_SVO_VERSOES: 'ok, inválida!' })).toThrow(/AVISO_PRIVACIDADE_SVO_VERSOES/);
        expect(versaoAvisoPrivacidadeReconhecida('x', ['x'])).toBe(true);
      });
    });
  });

  it('não repete dados pessoais nas mensagens de erro', () => {
    const resultado = validar({
      tipo_solicitante: 'INSTITUICAO',
      nome_instituicao: 'Hospital Sentinela',
      cpf_solicitante: '529.982.247-26',
      cnpj_solicitante: '12.ABC.345/01DE-99',
      nome_solicitante: 'Nome Sentinela Unico',
      email_solicitante: 'sentinela@example',
      descricao_ocorrencia: 'x',
      campo_extra: 'valor-sentinela-extra',
    });
    expect(resultado.success).toBe(false);
    const texto = mensagens(resultado);
    for (const sentinela of [
      '529.982.247-26',
      '52998224726',
      '12.ABC.345/01DE-99',
      '12ABC34501DE99',
      'Nome Sentinela Unico',
      'sentinela@example',
      'valor-sentinela-extra',
    ]) {
      expect(texto).not.toContain(sentinela);
    }
  });
});
