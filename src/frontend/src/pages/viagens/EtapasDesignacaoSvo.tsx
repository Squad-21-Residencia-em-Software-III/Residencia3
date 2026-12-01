import { useEffect, useState } from 'react';
import { Alert, Button } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { mensagemDeErro } from '../../services/api/http';
import { roteiroSvoApi } from '../../services/api/roteiroSvoApi';
import { rotuloEtapa } from '../../utils/roteiroSvo';

export function EtapasDesignacaoSvo({ ordemId }: { ordemId: number }) {
  const [etapas, setEtapas] = useState<Awaited<ReturnType<typeof roteiroSvoApi.designacao>>>();
  const [erro, setErro] = useState<string | null>(null);
  const [consulta, setConsulta] = useState(0);
  useEffect(() => {
    const controle = new AbortController();
    roteiroSvoApi.designacao(ordemId, controle.signal).then((dados) => {
      if (!controle.signal.aborted) setEtapas(dados);
    }).catch((error) => {
      if (!controle.signal.aborted) setErro(mensagemDeErro(error));
    });
    return () => controle.abort();
  }, [ordemId, consulta]);

  if (erro) return <Alert tone="danger">{erro}{' '}<Button type="button" variant="outline"
    onClick={() => { setErro(null); setConsulta((atual) => atual + 1); }}>Tentar novamente</Button></Alert>;
  if (!etapas) return etapas === undefined && recursoAtivo('mapasSvo') ? <p role="status">Consultando etapas da designação…</p> : null;
  return <ol className="list-inside list-decimal break-words text-sm" aria-label="Etapas da sua designação">
    {etapas.etapas.map((etapa) => <li key={`${etapa.ordemId}-${etapa.tipo}`}>
      {rotuloEtapa(etapa)} · {etapa.endereco}
    </li>)}
  </ol>;
}
