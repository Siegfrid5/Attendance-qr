// Browser entry. Authentication stays in Dovetail's server.
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { AuthProvider } from './auth/context.tsx';
import { App } from './App.tsx';
import './styles.css';
const root = document.getElementById('root');
if (!root)
    throw Error('Missing application root');
createRoot(root).render(<BrowserRouter><AuthProvider><App /></AuthProvider></BrowserRouter>);
