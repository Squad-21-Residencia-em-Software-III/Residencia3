import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Input, Modal, ModalFooter, Textarea } from '../../components/ui';
import { useAuth } from '../../contexts/AuthContext';
import { solicitacoesSvoApi } from '../../services/api/solicitacoesSvoApi';
import { mensagemDeErro } from '../../services/api/http';
import { SeletorLocalMapa } from '../../components/mapas/SeletorLocalMapa';
import { recursoAtivo } from '../../config/recursosBackend';
import { mapasApi } from '../../services/api/mapasApi';
import { formatarEnderecoMapa } from '../../utils/localizacaoMapa';
import type { LocalSvo } from '../../utils/roteiroSvo';

const LOCAL_VAZIO: LocalSvo = { endereco: '', coordenadas: null };
const LIMITE_LOCAL = 255;


export function ModalNovaSolicitacaoSvo({
  onClose,
  onCriada,
}: {
  onClose: () => void;
  onCriada: (id: number) => void;
}) {
  const { usuario } = useAuth();
  const [solicitante, setSolicitante] = useState('');
  const [local, setLocal] = useState<LocalSvo>(LOCAL_VAZIO);
  const [destino, setDestino] = useState<LocalSvo>(LOCAL_VAZIO);
  const [saida, setSaida] = useState('');
  const [retorno, setRetorno] = useState('');
  const [finalidade, setFinalidade] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const trava = useRef(false);
  const comMapa = recursoAtivo('mapasSvo');

  useEffect(() => {
    if (!comMapa) return;
    const controle = new AbortController();
    void mapasApi.buscar({ operacao: 'SVO', unidade: 'SVO', signal: controle.signal })
      .then(({ resultados }) => {
        const sede = resultados.find((resultado) => resultado.fonte === 'unidade');
        if (controle.signal.aborted || !sede) return;
        const endereco = formatarEnderecoMapa(sede);
        if (endereco.trim().length < 3 || endereco.length > LIMITE_LOCAL) return;
        setDestino((atual) => atual === LOCAL_VAZIO ? { endereco, coordenadas: sede.coordenadas } : atual);
      })
      .catch(() => { /* O preenchimento manual continua disponível. */ });
    return () => controle.abort();
  }, [comMapa]);

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (trava.current) return;
    if (!solicitante.trim() || !local.endereco.trim() || !destino.endereco.trim() || !saida || !finalidade.trim()) {
      setErro('Preencha os campos obrigatórios da solicitação.');
      return;
    }
    if (local.endereco.length > LIMITE_LOCAL || destino.endereco.length > LIMITE_LOCAL) {
      setErro('Os endereços devem ter até 255 caracteres.');
      return;
    }
    if (destino.endereco.trim().length < 3) {
      setErro('O endereço do destino deve ter pelo menos 3 caracteres.');
      return;
    }
    if (retorno && retorno <= saida) {
      setErro('O horário de retorno previsto deve ser posterior à saída.');
      return;
    }
    const detalhes = `${solicitante.trim()}\nSaída desejada: ${saida}\n${retorno ? `Retorno previsto: ${retorno}\n` : ''}Finalidade: ${finalidade.trim()}`;
    if (detalhes.length > 2000) {
      setErro('Os dados da solicitação excedem o limite permitido.');
      return;
    }
    trava.current = true;
    setEnviando(true);
    setErro(null);
    try {
      const criada = await solicitacoesSvoApi.criar({
        dados_solicitante: detalhes,
        local_ocorrencia: local.endereco.trim(),
        local_lat: local.coordenadas?.latitude ?? null,
        local_lng: local.coordenadas?.longitude ?? null,
        destino: destino.endereco.trim(),
        destino_lat: destino.coordenadas?.latitude ?? null,
        destino_lng: destino.coordenadas?.longitude ?? null,
      });
      onCriada(criada.id);
    } catch (error) {
      setErro(mensagemDeErro(error));
      trava.current = false;
      setEnviando(false);
    }
  }

  return (
    <Modal title="Nova solicitação SVO" maxWidth="560px" onClose={onClose} bloquearFechamento={enviando} fecharComEscape={false}>
      <form onSubmit={enviar} className="grid gap-4">
        {erro && <Alert tone="danger">{erro}</Alert>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label="Registrado por" value={usuario?.nome ?? ''} disabled />
          <Input label="Unidade" value="SVO" readOnly />
        </div>
        <Textarea
          id="dados-solicitante-svo"
          label="Dados do solicitante *"
          value={solicitante}
          onChange={(e) => setSolicitante(e.target.value)}
          required
          maxLength={2000}
          placeholder="Informe os dados do solicitante"
          rows={3}
          disabled={enviando}
        />
        {comMapa ? (
          <div className="grid gap-3">
            <SeletorLocalMapa
              id="local-ocorrencia-svo"
              label="Local de origem da ocorrência"
              valor={local.endereco}
              coordenadas={local.coordenadas}
              onChange={(endereco, coordenadas) => setLocal({ endereco, coordenadas })}
              maxLength={LIMITE_LOCAL}
              erro={local.endereco.length > LIMITE_LOCAL ? 'O endereço deve ter até 255 caracteres.' : undefined}
              operacao="SVO"
              exibicaoMapa="expansivel"
              obrigatorio
              desabilitado={enviando}
            />
            <SeletorLocalMapa
              id="destino-svo"
              label="Local de destino"
              valor={destino.endereco}
              coordenadas={destino.coordenadas}
              onChange={(endereco, coordenadas) => setDestino({ endereco, coordenadas })}
              maxLength={LIMITE_LOCAL}
              erro={destino.endereco.length > LIMITE_LOCAL ? 'O endereço deve ter até 255 caracteres.' : undefined}
              operacao="SVO"
              exibicaoMapa="expansivel"
              obrigatorio
              desabilitado={enviando}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            id="local-ocorrencia-svo"
            label="Local de origem da ocorrência *"
            value={local.endereco}
            onChange={(e) => setLocal({ endereco: e.target.value, coordenadas: null })}
            required
            maxLength={255}
            placeholder="Informe o local de origem da ocorrência"
            className="text-ellipsis"
            disabled={enviando}
          />
          <Input label="Local de Destino *" placeholder="Informe o destino da ocorrência" className="text-ellipsis" value={destino.endereco} onChange={(e) => setDestino({ endereco: e.target.value, coordenadas: null })} required maxLength={255} disabled={enviando} />
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input type="datetime-local" label="Data/Hora de Saída Desejada *" value={saida} onChange={(e) => setSaida(e.target.value)} required disabled={enviando} />
          <Input type="datetime-local" label="Retorno Previsto (Opcional)" value={retorno} onChange={(e) => setRetorno(e.target.value)} disabled={enviando} />
        </div>
        <Textarea label="Finalidade Institucional *" placeholder="Descreva a finalidade da viagem" value={finalidade} onChange={(e) => setFinalidade(e.target.value)} required rows={3} maxLength={1500} disabled={enviando} />
        <ModalFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={enviando}>
            Cancelar
          </Button>
          <Button type="submit" disabled={enviando}>
            {enviando ? 'Enviando...' : 'Registrar solicitação'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
