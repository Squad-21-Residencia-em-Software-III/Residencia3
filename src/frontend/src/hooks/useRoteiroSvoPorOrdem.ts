import { useEffect, useState } from 'react';
import { mensagemDeErro } from '../services/api/http';
import { roteiroSvoApi, type RoteiroSvoVigente } from '../services/api/roteiroSvoApi';

export function useRoteiroSvoPorOrdem(ordemId?: number) {
  const [consulta, setConsulta] = useState(0);
  const [resultado, setResultado] = useState<{
    ordemId: number;
    consulta: number;
    dados: RoteiroSvoVigente | null;
    erro: string | null;
  }>();
  useEffect(() => {
    if (ordemId === undefined) return;
    const controle = new AbortController();
    roteiroSvoApi.porOrdem(ordemId, controle.signal).then((dados) => {
      if (!controle.signal.aborted) setResultado({ ordemId, consulta, dados, erro: null });
    }).catch((error) => {
      if (!controle.signal.aborted) setResultado({ ordemId, consulta, dados: null, erro: mensagemDeErro(error) });
    });
    return () => controle.abort();
  }, [ordemId, consulta]);

  const atual = resultado?.ordemId === ordemId && resultado?.consulta === consulta ? resultado : undefined;
  return {
    dados: atual?.dados ?? null,
    erro: atual?.erro ?? null,
    carregando: ordemId !== undefined && !atual,
    recarregar: () => setConsulta((atual) => atual + 1),
  };
}
