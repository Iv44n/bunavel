import { Body, Container, Head, Heading, Html, Link, Preview, Text } from 'react-email';

export interface DigestProps {
  name: string;
  /** The day the digest covers, YYYY-MM-DD. */
  day: string;
  /** Names of the people who joined that day (the first few). */
  newcomers: string[];
  joined: number;
  members: number;
  unsubscribeUrl: string;
}

export function Digest({ name, day, newcomers, joined, members, unsubscribeUrl }: DigestProps) {
  const others = joined - newcomers.length;

  return (
    <Html lang="en">
      <Head />
      <Preview>
        {joined === 1 ? '1 person' : `${joined} people`} joined Acme on {day}
      </Preview>
      <Body style={{ fontFamily: 'sans-serif' }}>
        <Container>
          <Heading>Your Acme digest for {day}</Heading>
          <Text>Hi {name}, here is what happened.</Text>
          <Text>
            New members: {newcomers.join(', ')}
            {others > 0 ? ` and ${others} more` : ''}.
          </Text>
          <Text>Acme now has {members} members.</Text>
          <Text data-skip-in-text style={{ color: '#666', fontSize: 12 }}>
            <Link href={unsubscribeUrl}>Unsubscribe from the digest</Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

Digest.PreviewProps = {
  name: 'Ada',
  day: '2026-12-13',
  newcomers: ['Grace', 'Lin'],
  joined: 2,
  members: 12,
  unsubscribeUrl: 'http://localhost:3000/unsubscribe?token=preview',
} satisfies DigestProps;

export default Digest;
