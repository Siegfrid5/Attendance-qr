import { createRoot } from 'react-dom/client';
import { FeedingApp } from '../../modules/feeding/client/app.tsx';
import './feeding.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing feeding application root');
createRoot(root).render(<FeedingApp/>);
