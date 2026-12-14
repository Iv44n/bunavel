import { Body, Button, Container, Head, Heading, Html, Preview, Text } from 'react-email';

export interface WelcomeProps {
  name: string;
  url: string;
}

/** The welcome email, a React Email component. `data-skip-in-text` keeps the footer out of the text part. */
export function Welcome({ name, url }: WelcomeProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>Welcome to the shelter, {name}</Preview>
      <Body style={{ fontFamily: 'sans-serif' }}>
        <Container>
          <Heading>Welcome, {name}!</Heading>
          <Text>Thanks for signing up. Your future cat is waiting.</Text>
          <Button href={url} style={{ background: '#000', color: '#fff', padding: '12px 20px' }}>
            Meet the cats
          </Button>
          <Text data-skip-in-text>Sent by Cats Shelter.</Text>
        </Container>
      </Body>
    </Html>
  );
}

// Sample props for React Email's preview server.
Welcome.PreviewProps = { name: 'Ada', url: 'https://example.com/cats' } satisfies WelcomeProps;

export default Welcome;
