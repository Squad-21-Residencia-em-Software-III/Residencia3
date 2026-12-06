import { describe, expect, it } from 'vitest';
import {
  cnpjValido,
  cpfValido,
  criarEstadoInicialFormulario,
  formatarCnpj,
  formatarCpf,
  montarPayloadSolicitacaoExterna,
  normalizarCnpj,
  normalizarCpf,
  validarEtapa,
} from './solicitacaoExternaForm';

describe('solicitacaoExternaForm — CPF e CNPJ (numérico e alfanumérico, SCRUM-411)', () => {
  it('valida CPF com e sem máscara, preservando zeros iniciais e rejeitando letras/dígitos inválidos', () => {
    expect(cpfValido('52998224725')).toBe(true);
    expect(cpfValido('529.982.247-25')).toBe(true);
    expect(cpfValido('012.345.678-90')).toBe(true);
    expect(normalizarCpf('012.345.678-90')).toBe('01234567890');
    expect(formatarCpf('01234567890')).toBe('012.345.678-90');

    expect(cpfValido('529.982.247-26')).toBe(false);
    expect(cpfValido('111.111.111-11')).toBe(false);
    expect(cpfValido('529.982.247-2A')).toBe(false);
    expect(cpfValido('529abc98224725')).toBe(false);
  });

  it('valida e formata CNPJ numérico legado e alfanumérico (IN RFB 2.229/2024), preservando zeros iniciais', () => {
    expect(cnpjValido('11.222.333/0001-81')).toBe(true);
    expect(cnpjValido('00.394.460/0058-87')).toBe(true);
    expect(cnpjValido('12.ABC.345/01DE-35')).toBe(true);
    expect(cnpjValido('12.abc.345/01de-35')).toBe(true);
    expect(cnpjValido('00.ABC.123/0001-86')).toBe(true);

    expect(normalizarCnpj('00.abc.123/0001-86')).toBe('00ABC123000186');
    expect(formatarCnpj('00abc123000186')).toBe('00.ABC.123/0001-86');
    expect(formatarCnpj('00394460005887')).toBe('00.394.460/0058-87');

    expect(cnpjValido('11.222.333/0001-82')).toBe(false);
    expect(cnpjValido('12.ABC.345/01DE-36')).toBe(false);
    expect(cnpjValido('12.ABC.345/01DE-3A')).toBe(false);
    expect(cnpjValido('12.ÁBC.345/01DE-35')).toBe(false);
    expect(cnpjValido('12.ßC.345/01DE-35')).toBe(false);
    expect(cnpjValido('00.000.000/0000-00')).toBe(false);
    expect(cnpjValido('11.111.111/1111-11')).toBe(false);
  });

  it('preserva caracteres inválidos e posições excedentes para rejeição explícita', () => {
    const cpfComLetra = formatarCpf('529.982.247-25x');
    const cpfExcedente = formatarCpf('529.982.247-251');
    const cnpjExcedente = formatarCnpj('00.ABC.123/0001-86x');
    const cnpjUnicode = formatarCnpj('00.abc.123/0001-86ß');

    expect(cpfComLetra).toBe('529.982.247-25x');
    expect(cpfExcedente).toBe('529.982.247-251');
    expect(cnpjExcedente).toBe('00.ABC.123/0001-86X');
    expect(cnpjUnicode).toBe('00.ABC.123/0001-86ß');
    expect(cpfValido(cpfComLetra)).toBe(false);
    expect(cpfValido(cpfExcedente)).toBe(false);
    expect(cnpjValido(cnpjExcedente)).toBe(false);
    expect(cnpjValido(cnpjUnicode)).toBe(false);
  });

  it('monta payload estrito sem enviar campos ocultos ou incompatíveis entre PF, Instituição+CNPJ e Instituição+CPF', () => {
    const base = {
      ...criarEstadoInicialFormulario(),
      nomeSolicitante: 'Representante Sintetico',
      telefoneSolicitante: '(79) 99999-0000',
      emailSolicitante: 'rep@example.invalid',
      nomeFalecido: 'Falecido Sintetico',
      localOcorrencia: 'Rua Sintetica',
      numeroImovel: '10',
      dataHoraOcorrencia: '2026-12-01T10:00',
      descricaoOcorrencia: 'Descricao sintetica valida.',
      cienciaAvisoPrivacidade: true,
    };

    const pf = montarPayloadSolicitacaoExterna({
      ...base,
      tipoSolicitante: 'PESSOA_FISICA',
      tipoDocumentoSolicitante: 'CPF',
      cpfSolicitante: '012.345.678-90',
      cnpjSolicitante: '12.ABC.345/01DE-35',
      nomeInstituicao: 'Hospital Oculto',
    });
    expect(pf.cpf_solicitante).toBe('01234567890');
    expect(pf).not.toHaveProperty('cnpj_solicitante');
    expect(pf).not.toHaveProperty('nome_instituicao');

    const instCnpj = montarPayloadSolicitacaoExterna({
      ...base,
      tipoSolicitante: 'INSTITUICAO',
      tipoDocumentoSolicitante: 'CNPJ',
      nomeInstituicao: 'Hospital Regional',
      cpfSolicitante: '529.982.247-25',
      cnpjSolicitante: '00.abc.123/0001-86',
    });
    expect(instCnpj.nome_instituicao).toBe('Hospital Regional');
    expect(instCnpj.cnpj_solicitante).toBe('00ABC123000186');
    expect(instCnpj).not.toHaveProperty('cpf_solicitante');

    const instCpf = montarPayloadSolicitacaoExterna({
      ...base,
      tipoSolicitante: 'INSTITUICAO',
      tipoDocumentoSolicitante: 'CPF',
      nomeInstituicao: 'Hospital Regional',
      cpfSolicitante: '529.982.247-25',
      cnpjSolicitante: '00.abc.123/0001-86',
    });
    expect(instCpf.nome_instituicao).toBe('Hospital Regional');
    expect(instCpf.cpf_solicitante).toBe('52998224725');
    expect(instCpf).not.toHaveProperty('cnpj_solicitante');
  });

  it('valida etapa 1 corretamente para CNPJ inválido, letras nos DVs e documento ausente', () => {
    const estadoInst = {
      ...criarEstadoInicialFormulario(),
      tipoSolicitante: 'INSTITUICAO' as const,
      tipoDocumentoSolicitante: 'CNPJ' as const,
      nomeInstituicao: 'Hospital Teste',
      nomeSolicitante: 'Responsavel Teste',
      telefoneSolicitante: '(79) 99999-0000',
      emailSolicitante: 'inst@example.invalid',
    };

    expect(validarEtapa(1, estadoInst).cnpjSolicitante).toMatch(/CNPJ da instituição é obrigatório/i);
    expect(validarEtapa(1, { ...estadoInst, cnpjSolicitante: '12.ABC.345/01DE-3A' }).cnpjSolicitante).toMatch(
      /CNPJ válido/i,
    );
    expect(validarEtapa(1, { ...estadoInst, cnpjSolicitante: '12.ABC.345/01DE-35' })).toEqual({});
  });
});
