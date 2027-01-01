import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./auth/AuthContext";
import Layout from "./components/Layout";
import { Spinner } from "./components/ui";
import Login from "./pages/Login";
import Home from "./pages/Home";
import Meals from "./pages/Meals";
import Fridge from "./pages/Fridge";
import Profile from "./pages/Profile";

// Pages lourdes (calendrier, graphiques) chargées à la demande
const Agenda = lazy(() => import("./pages/Agenda"));
const History = lazy(() => import("./pages/History"));
const Admin = lazy(() => import("./admin"));
const Catalog = lazy(() => import("./pages/Catalog"));
const Habits = lazy(() => import("./pages/Habits"));
const Activities = lazy(() => import("./pages/Activities"));
const Records = lazy(() => import("./pages/Records"));
const Segments = lazy(() => import("./pages/Segments"));
const SegmentPage = lazy(() => import("./pages/SegmentPage"));
const ActivityMap = lazy(() => import("./pages/ActivityMap"));
const GearPage = lazy(() => import("./pages/GearPage"));
const Wellness = lazy(() => import("./pages/Wellness"));
const ActivityPage = lazy(() => import("./pages/ActivityPage"));
const YearReview = lazy(() => import("./pages/YearReview"));
const RecipeCreator = lazy(() => import("./pages/RecipeCreator"));

export default function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (!user) return <Login />;

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="repas" element={user.nutrition_active ? <Meals /> : <Navigate to="/" replace />} />
        <Route path="frigo" element={user.nutrition_active ? <Fridge /> : <Navigate to="/" replace />} />
        <Route path="agenda" element={<Suspense fallback={<Spinner />}><Agenda /></Suspense>} />
        <Route path="sport" element={<Navigate to="/agenda" replace />} />
        <Route path="historique" element={<Suspense fallback={<Spinner />}><History /></Suspense>} />
        <Route path="annee" element={<Suspense fallback={<Spinner />}><YearReview /></Suspense>} />
        <Route path="forme" element={<Suspense fallback={<Spinner />}><Wellness /></Suspense>} />
        <Route path="createur" element={user.nutrition_active && user.createur_recette_active
          ? <Suspense fallback={<Spinner />}><RecipeCreator /></Suspense> : <Navigate to="/" replace />} />
        <Route path="habitudes" element={user.habitudes_active ? <Suspense fallback={<Spinner />}><Habits /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites" element={user.activites_active ? <Suspense fallback={<Spinner />}><Activities /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/records" element={user.activites_active ? <Suspense fallback={<Spinner />}><Records /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/segments" element={user.activites_active ? <Suspense fallback={<Spinner />}><Segments /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/segments/:id" element={user.activites_active ? <Suspense fallback={<Spinner />}><SegmentPage /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/carte" element={user.activites_active ? <Suspense fallback={<Spinner />}><ActivityMap /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/materiel" element={user.activites_active ? <Suspense fallback={<Spinner />}><GearPage /></Suspense> : <Navigate to="/" replace />} />
        <Route path="activites/:id" element={user.activites_active ? <Suspense fallback={<Spinner />}><ActivityPage /></Suspense> : <Navigate to="/" replace />} />
        <Route path="profil" element={<Profile />} />
        <Route path="catalogue" element={user.nutrition_active ? <Suspense fallback={<Spinner />}><Catalog /></Suspense> : <Navigate to="/" replace />} />
        {user.is_admin && <Route path="admin/*" element={<Suspense fallback={<Spinner />}><Admin /></Suspense>} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
