import { createRoot } from 'react-dom/client';
import '@fontsource-variable/noto-sans-thai';
import '@fontsource-variable/space-grotesk';
import { Studio } from './Studio';
import './studio.css';

createRoot(document.getElementById('root')!).render(<Studio />);
