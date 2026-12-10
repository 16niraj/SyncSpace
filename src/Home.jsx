import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { generateRoomId } from './utils/roomContent';

export default function Home() {
  const navigate = useNavigate();

  useEffect(() => {
    navigate(`/room/${generateRoomId()}`, { replace: true });
  }, [navigate]);

  return <div className="min-h-screen bg-[#FAFAFA]" />; // Blank screen during redirect
}