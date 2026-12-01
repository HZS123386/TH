import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './generation-shell.css';

type GenerationState = {title:string; message:string};
type GenerationEvent = CustomEvent<Partial<GenerationState>>;

function currentState(host:HTMLElement):GenerationState {
  const language = document.documentElement.lang;
  const text = (id:string) => {
    const node = host.querySelector<HTMLElement>('#' + id);
    return node?.querySelector<HTMLElement>('.fate-startup-' + language)?.textContent || node?.textContent || '';
  };
  return {
    title: text('fate-generation-status-title'),
    message: text('fate-generation-status-message')
  };
}

function GenerationShell({initial}:{initial:GenerationState}) {
  const [content,setContent] = useState(initial);
  useEffect(() => {
    const update = (event:Event) => {
      const detail = (event as GenerationEvent).detail || {};
      setContent(previous => ({
        title: detail.title || previous.title,
        message: detail.message || previous.message
      }));
    };
    window.addEventListener('fate-generation-state',update);
    return () => window.removeEventListener('fate-generation-state',update);
  },[]);
  return <div className="fate-generation-status-card mx-auto w-full max-w-[520px] px-2">
    <div className="fate-generation-status-brand select-none" aria-hidden="true">✦ FATE</div>
    <h1 id="fate-generation-status-title">{content.title}</h1>
    <div className="mx-auto mb-5 h-[3px] w-32 overflow-hidden rounded-full bg-[#79648655]" aria-hidden="true">
      <span className="fate-shell-progress block h-full w-10 rounded-full bg-[#efc878]" />
    </div>
    <p id="fate-generation-status-message">{content.message}</p>
  </div>;
}

const host = document.getElementById('fate-generation-status');
if (host) {
  const initial = currentState(host);
  createRoot(host).render(<GenerationShell initial={initial}/>);
  document.documentElement.dataset.reactH5 = 'ready';
  performance.mark?.('fate-react-h5-ready');
}
