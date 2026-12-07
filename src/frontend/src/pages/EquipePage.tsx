import { useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { KeyRound, Shield, UserCheck, Users } from 'lucide-react';
import { Alert, Card } from '../components/ui';
import { usePermissao } from '../utils/permissoes';
import ClassesAcessoPage from './classesAcesso/ClassesAcessoPage';
import EquipesSvoPage from './EquipesSvoPage';
import MotoristasPage from './MotoristasPage';
import UsuariosPage from './UsuariosPage';
import { cn } from '../utils/cn';

type AbaEquipe = 'usuarios' | 'classes' | 'motoristas' | 'equipes-svo';

interface DefinicaoAba {
  id: AbaEquipe;
  label: string;
  autorizada: boolean;
  icone: typeof Shield;
}

export default function EquipePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { pode } = usePermissao();

  const podeUsuarios = pode('usuarios.consultar') || pode('usuarios.gerenciar');
  const podeClasses = pode('classes.acessar');
  const podeMotoristas = pode('motoristas.acessar');
  const podeEquipesSvo = pode('equipeSvo.acessar') || pode('equipeSvo.gerenciar');

  // D53: ordem exata obrigatória: Usuários → Classes de usuário → Motoristas → Equipe SVO
  const abasAutorizadas = useMemo<DefinicaoAba[]>(() => {
    const todas: DefinicaoAba[] = [
      { id: 'usuarios', label: 'Usuários', autorizada: podeUsuarios, icone: Shield },
      { id: 'classes', label: 'Classes de usuário', autorizada: podeClasses, icone: KeyRound },
      { id: 'motoristas', label: 'Motoristas', autorizada: podeMotoristas, icone: UserCheck },
      { id: 'equipes-svo', label: 'Equipe SVO', autorizada: podeEquipesSvo, icone: Users },
    ];
    return todas.filter((aba) => aba.autorizada);
  }, [podeUsuarios, podeClasses, podeMotoristas, podeEquipesSvo]);

  const abaUrl = searchParams.get('aba') as AbaEquipe | null;
  const primeiraAba = abasAutorizadas[0]?.id ?? null;
  const abaUrlAutorizada =
    abaUrl !== null && abasAutorizadas.some((aba) => aba.id === abaUrl) ? abaUrl : null;
  const abaAtiva = abaUrlAutorizada ?? primeiraAba;

  useEffect(() => {
    // D53: se a URL pedir uma aba não autorizada ou inválida, corrige sem montar o módulo proibido
    if (primeiraAba && abaUrl && !abaUrlAutorizada) {
      setSearchParams({ aba: primeiraAba }, { replace: true });
    }
  }, [abaUrl, abaUrlAutorizada, primeiraAba, setSearchParams]);

  if (!abaAtiva) {
    return (
      <Card>
        <Alert tone="danger" title="Acesso não autorizado">
          Você não possui permissão para acessar nenhum módulo desta seção.
        </Alert>
      </Card>
    );
  }

  const mudarAba = (aba: AbaEquipe) => {
    setSearchParams({ aba }, { replace: true });
  };

  return (
    <div className="space-y-6">
      {abasAutorizadas.length > 1 && (
        <div className="flex items-center">
          <div
            role="tablist"
            aria-label="Módulos de Equipe"
            className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-slate-300/50 bg-slate-200/70 p-1.5 shadow-2xs"
          >
            {abasAutorizadas.map((aba) => {
              const Icone = aba.icone;
              const selecionada = abaAtiva === aba.id;
              return (
                <button
                  key={aba.id}
                  type="button"
                  role="tab"
                  aria-selected={selecionada}
                  onClick={() => mudarAba(aba.id)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold transition-all duration-200 sm:px-5',
                    selecionada
                      ? 'bg-white font-bold text-navy-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 active:bg-slate-200/50',
                  )}
                >
                  <Icone size={16} aria-hidden="true" />
                  <span>{aba.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div key={abaAtiva} className="animate-tab-fade">
        {abaAtiva === 'usuarios' ? (
          <UsuariosPage />
        ) : abaAtiva === 'classes' ? (
          <ClassesAcessoPage />
        ) : abaAtiva === 'motoristas' ? (
          <MotoristasPage />
        ) : (
          <EquipesSvoPage />
        )}
      </div>
    </div>
  );
}
